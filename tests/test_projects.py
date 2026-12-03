"""Projects: folder-like grouping for papers.

A project groups papers, it never owns them — deleting one must leave every paper, answer and card
exactly where it was. A paper may sit in several projects, so the API replaces the whole set.
"""
import pytest


@pytest.fixture()
def client(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    import app as appmod
    import db

    dbp = tmp_path / "reader.db"
    monkeypatch.setattr(appmod, "DB_PATH", str(dbp))
    monkeypatch.setattr(appmod, "DRAFT_IMAGES", tmp_path / "drafts")
    monkeypatch.setattr(appmod, "DATA", tmp_path)
    db.init(str(dbp))
    db._tls.__dict__.pop("conn", None)
    conn = db.get_conn()
    a = db.upsert_work(conn, "paper-a", "Notochord morphogenesis in zebrafish")
    b = db.upsert_work(conn, "paper-b", "Trunk organoids from iPSC")
    return TestClient(appmod.app), conn, a, b


def test_create_and_list_projects(client):
    http, conn, a, b = client
    r = http.post("/api/projects", json={"name": "Notochord"})
    assert r.status_code == 200 and r.json()["created"] is True
    rows = http.get("/api/projects").json()["projects"]
    assert [x["name"] for x in rows] == ["Notochord"]
    assert rows[0]["n_works"] == 0


def test_same_name_is_not_duplicated(client):
    http, conn, a, b = client
    first = http.post("/api/projects", json={"name": "Notochord"}).json()
    again = http.post("/api/projects", json={"name": " notochord "}).json()
    assert again["id"] == first["id"] and again["created"] is False
    assert len(http.get("/api/projects").json()["projects"]) == 1


def test_a_project_needs_a_name(client):
    http, conn, a, b = client
    assert http.post("/api/projects", json={"name": "   "}).status_code == 400


def test_file_one_paper_into_several_projects(client):
    http, conn, a, b = client
    p1 = http.post("/api/projects", json={"name": "Notochord"}).json()["id"]
    p2 = http.post("/api/projects", json={"name": "Organoids"}).json()["id"]

    r = http.put(f"/api/works/{a}/projects", json={"project_ids": [p1, p2]})
    assert r.json()["project_ids"] == sorted([p1, p2])

    row = [x for x in http.get("/api/papers").json() if x["id"] == a][0]
    assert sorted(x["id"] for x in row["projects"]) == sorted([p1, p2])

    # replace, not merge: the picker sends the complete set
    http.put(f"/api/works/{a}/projects", json={"project_ids": [p2]})
    row = [x for x in http.get("/api/papers").json() if x["id"] == a][0]
    assert [x["id"] for x in row["projects"]] == [p2]


def test_unknown_project_ids_are_ignored(client):
    http, conn, a, b = client
    p1 = http.post("/api/projects", json={"name": "Real"}).json()["id"]
    r = http.put(f"/api/works/{a}/projects", json={"project_ids": [p1, 999999]})
    assert r.json()["project_ids"] == [p1]


def test_filing_an_unknown_work_is_404(client):
    http, conn, a, b = client
    assert http.put("/api/works/999999/projects", json={"project_ids": []}).status_code == 404


def test_bulk_filing_from_the_library(client):
    http, conn, a, b = client
    pid = http.post("/api/projects", json={"name": "Urgent review"}).json()["id"]
    r = http.post(f"/api/projects/{pid}/works", json={"work_ids": [a, b]})
    assert r.status_code == 200 and r.json()["added"] == 2
    assert [x for x in r.json()["projects"] if x["id"] == pid][0]["n_works"] == 2
    # re-running is harmless
    assert http.post(f"/api/projects/{pid}/works", json={"work_ids": [a, b]}).json()["added"] == 0


def test_bulk_filing_into_a_missing_project_is_404(client):
    http, conn, a, b = client
    assert http.post("/api/projects/999999/works", json={"work_ids": [a]}).status_code == 404


def test_papers_can_be_filtered_by_project(client):
    http, conn, a, b = client
    pid = http.post("/api/projects", json={"name": "Only A"}).json()["id"]
    http.put(f"/api/works/{a}/projects", json={"project_ids": [pid]})
    ids = [x["id"] for x in http.get(f"/api/papers?project={pid}").json()]
    assert ids == [a]
    assert len(http.get("/api/papers").json()) == 2


def test_rename_and_duplicate_rename(client):
    http, conn, a, b = client
    p1 = http.post("/api/projects", json={"name": "Old"}).json()["id"]
    http.post("/api/projects", json={"name": "Other"})
    assert http.patch(f"/api/projects/{p1}", json={"name": "New"}).json()["name"] == "New"
    assert http.patch(f"/api/projects/{p1}", json={"name": "other"}).status_code == 400


def test_deleting_a_project_keeps_the_papers(client):
    http, conn, a, b = client
    pid = http.post("/api/projects", json={"name": "Temporary"}).json()["id"]
    http.put(f"/api/works/{a}/projects", json={"project_ids": [pid]})
    assert http.delete(f"/api/projects/{pid}").json()["unlinked"] == 1
    assert http.get("/api/projects").json()["projects"] == []
    row = [x for x in http.get("/api/papers").json() if x["id"] == a][0]
    assert row["projects"] == []
    assert len(http.get("/api/papers").json()) == 2


def test_old_database_gains_the_tables(tmp_path):
    """A DB created before projects existed must gain them on the next connect."""
    import sqlite3
    import db

    dbp = tmp_path / "old.db"
    raw = sqlite3.connect(dbp)
    raw.execute("CREATE TABLE works (id INTEGER PRIMARY KEY, slug TEXT UNIQUE, title TEXT, "
                "active_file_id INT, verdict TEXT)")
    raw.execute("INSERT INTO works(slug, title) VALUES ('legacy','Legacy paper')")
    raw.commit()
    raw.close()

    db.init(str(dbp))
    db._tls.__dict__.pop("conn", None)
    conn = db.get_conn()
    names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert {"projects", "work_projects"} <= names
    pid = db.create_project(conn, "After migration")["id"]
    wid = conn.execute("SELECT id FROM works WHERE slug='legacy'").fetchone()["id"]
    db.set_work_projects(conn, wid, [pid])
    assert db.projects_by_work(conn)[wid][0]["name"] == "After migration"


def test_projects_live_client_side_counts_come_from_the_server(client):
    """The number on a project tab is computed from /api/projects, so an inactive file still counts."""
    http, conn, a, b = client
    pid = http.post("/api/projects", json={"name": "Counted"}).json()["id"]
    http.post(f"/api/projects/{pid}/works", json={"work_ids": [b]})
    assert [x for x in http.get("/api/projects").json()["projects"] if x["id"] == pid][0]["n_works"] == 1
