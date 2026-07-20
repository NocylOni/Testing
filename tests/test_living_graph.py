"""Tests for the living knowledge graph: ingest loop, bitemporality, audit trail."""

import time
import unittest

from living_graph import Fact, LivingGraph
from living_graph.models import utcnow


class TestExtraction(unittest.TestCase):
    def setUp(self):
        self.g = LivingGraph()

    def tearDown(self):
        self.g.close()

    def test_extracts_entities_and_relationships(self):
        report = self.g.ingest("Alice works at Acme Corp. Acme Corp is based in Berlin.")
        self.assertEqual(len(report.edges_written), 2)
        self.assertIsNotNone(self.g.store.find_node("Alice"))
        self.assertIsNotNone(self.g.store.find_node("Acme Corp"))
        self.assertIsNotNone(self.g.store.find_node("Berlin"))

    def test_temporal_hint_sets_valid_time(self):
        report = self.g.ingest("Alice works at Acme Corp since 2019")
        edge = self.g.store.get_edge(report.edges_written[0])
        self.assertTrue(edge.valid_from.startswith("2019-01-01"))

    def test_role_pattern(self):
        self.g.ingest("Carol is the CEO of Acme Corp")
        edges = self.g.now()
        self.assertEqual(edges[0].predicate, "ceo_of")


class TestReadWriteLoop(unittest.TestCase):
    def setUp(self):
        self.g = LivingGraph()

    def tearDown(self):
        self.g.close()

    def test_no_conflict_writes_new_edge(self):
        report = self.g.ingest("Alice works at Acme Corp")
        self.assertEqual(len(report.edges_written), 1)
        self.assertEqual(report.edges_invalidated, [])

    def test_conflict_invalidates_and_supersedes(self):
        r1 = self.g.ingest("Alice works at Acme Corp")
        old_id = r1.edges_written[0]
        r2 = self.g.ingest("Alice works at Globex")
        self.assertEqual(r2.edges_invalidated, [old_id])
        self.assertEqual(len(r2.edges_written), 1)

        old = self.g.store.get_edge(old_id)
        # invalidated, not deleted; supersession chain links old -> new
        self.assertIsNotNone(old.invalidated_at)
        self.assertIsNotNone(old.valid_to)
        self.assertEqual(old.superseded_by, r2.edges_written[0])

        current = self.g.now()
        self.assertEqual(len(current), 1)
        self.assertEqual(current[0].id, r2.edges_written[0])

    def test_nothing_deleted_graph_grows(self):
        self.g.ingest("Alice works at Acme Corp")
        self.g.ingest("Alice works at Globex")
        self.g.ingest("Alice works at Initech")
        stats = self.g.store.stats()
        self.assertEqual(stats["edges_total"], 3)
        self.assertEqual(stats["edges_current"], 1)
        self.assertEqual(stats["edges_expired"], 2)

    def test_reaffirmation_adds_provenance_no_duplicate(self):
        r1 = self.g.ingest("Alice works at Acme Corp")
        r2 = self.g.ingest("Alice works at Acme Corp")
        self.assertEqual(r2.edges_written, [])
        self.assertEqual(r2.edges_reaffirmed, r1.edges_written)
        edge = self.g.store.get_edge(r1.edges_written[0])
        self.assertEqual(len(edge.episodes), 2)

    def test_non_functional_predicate_accumulates(self):
        self.g.ingest("Acme Corp acquired Initech")
        self.g.ingest("Acme Corp acquired Globex")
        self.assertEqual(len(self.g.now()), 2)  # both remain current

    def test_inverse_functional_conflict_new_ceo_displaces_old(self):
        r1 = self.g.ingest("Carol is the CEO of Acme Corp")
        r2 = self.g.ingest("Dana is the CEO of Acme Corp")
        self.assertEqual(r2.edges_invalidated, r1.edges_written)
        current = self.g.now()
        self.assertEqual(len(current), 1)
        dana = self.g.store.find_node("Dana")
        self.assertEqual(current[0].subject_id, dana.id)
        old = self.g.store.get_edge(r1.edges_written[0])
        self.assertEqual(old.superseded_by, r2.edges_written[0])

    def test_negative_fact_ends_edge_without_replacement(self):
        r1 = self.g.ingest("Alice works at Acme Corp")
        r2 = self.g.ingest("Alice left Acme Corp")
        self.assertEqual(r2.edges_invalidated, r1.edges_written)
        self.assertEqual(r2.edges_written, [])
        self.assertEqual(self.g.now(), [])

    def test_structured_fact_ingestion(self):
        report = self.g.ingest_facts(
            [Fact(subject="Sensor-7", predicate="located_in", object="Lab B",
                  confidence=1.0)],
            source="agent:mapper",
        )
        self.assertEqual(len(report.edges_written), 1)
        ep = self.g.store.get_episode(report.episode_id)
        self.assertEqual(ep.kind, "agent_output")


class TestBitemporal(unittest.TestCase):
    def setUp(self):
        self.g = LivingGraph()

    def tearDown(self):
        self.g.close()

    def test_valid_time_query(self):
        self.g.ingest("Alice works at Acme Corp since 2018")
        self.g.ingest("Alice works at Globex since 2022")
        at_2019 = self.g.at("2019-06-01T00:00:00+00:00")
        at_2023 = self.g.at("2023-06-01T00:00:00+00:00")
        self.assertEqual(len(at_2019), 1)
        self.assertEqual(len(at_2023), 1)
        acme = self.g.store.find_node("Acme Corp")
        globex = self.g.store.find_node("Globex")
        self.assertEqual(at_2019[0].object_id, acme.id)
        self.assertEqual(at_2023[0].object_id, globex.id)

    def test_record_time_query_time_travels_beliefs(self):
        self.g.ingest("Alice works at Acme Corp")
        checkpoint = utcnow()
        time.sleep(1.1)  # second-precision timestamps need distinct seconds
        self.g.ingest("Alice works at Globex")

        known_then = self.g.as_known_at(checkpoint)
        acme = self.g.store.find_node("Acme Corp")
        self.assertEqual(len(known_then), 1)
        self.assertEqual(known_then[0].object_id, acme.id)

        known_now = self.g.as_known_at(utcnow())
        globex = self.g.store.find_node("Globex")
        self.assertEqual(len(known_now), 1)
        self.assertEqual(known_now[0].object_id, globex.id)

    def test_bitemporal_reconstructs_past_belief(self):
        # The system learns Alice@Acme; later it learns Alice@Globex, which
        # closes the Acme edge's valid time. But at the checkpoint, the system
        # still believed Alice@Acme was open-ended — bitemporal queries must
        # reflect the belief as it stood then, not the closure applied later.
        self.g.ingest("Alice works at Acme Corp since 2018")
        checkpoint = utcnow()
        time.sleep(1.1)
        self.g.ingest("Alice works at Globex since 2022")

        believed = self.g.bitemporal("2023-01-01T00:00:00+00:00", checkpoint)
        acme = self.g.store.find_node("Acme Corp")
        self.assertEqual(len(believed), 1)
        self.assertEqual(believed[0].object_id, acme.id)

        believed_now = self.g.bitemporal("2023-01-01T00:00:00+00:00", utcnow())
        globex = self.g.store.find_node("Globex")
        self.assertEqual(len(believed_now), 1)
        self.assertEqual(believed_now[0].object_id, globex.id)

    def test_history_preserves_all_versions(self):
        self.g.ingest("Alice works at Acme Corp")
        self.g.ingest("Alice works at Globex")
        history = self.g.history("Alice", "works_at")
        self.assertEqual(len(history), 2)
        self.assertFalse(history[0].is_current)
        self.assertTrue(history[1].is_current)


class TestEntityResolution(unittest.TestCase):
    def setUp(self):
        self.g = LivingGraph()

    def tearDown(self):
        self.g.close()

    def test_alias_before_node_exists(self):
        self.g.merge_entities("IBM", "Big Blue")
        self.g.ingest("Big Blue acquired Red Hat")
        ibm = self.g.store.find_node("IBM")
        edges = self.g.store.edges(subject_id=ibm.id, current_only=True)
        self.assertEqual(len(edges), 1)
        self.assertIsNone(self.g.store.conn.execute(
            "SELECT * FROM nodes WHERE key = 'big blue'").fetchone())

    def test_same_as_in_text_merges_nodes(self):
        self.g.ingest("Robert Kane works at Acme Corp")
        self.g.ingest("Bob Kane lives in Boston")
        r = self.g.ingest("Robert Kane is also known as Bob Kane")
        self.assertTrue(any("identity" in n for n in r.notes))
        robert = self.g.store.find_node("Robert Kane")
        bob = self.g.store.find_node("Bob Kane")     # resolves via alias
        self.assertEqual(robert.id, bob.id)
        # both halves' facts now hang off one node
        facts = self.g.store.edges(subject_id=robert.id, current_only=True)
        self.assertEqual({e.predicate for e in facts}, {"works_at", "lives_in"})

    def test_merge_collapses_duplicates_and_keeps_provenance(self):
        r1 = self.g.ingest("Robert Kane works at Acme Corp")
        r2 = self.g.ingest("Bob Kane works at Acme Corp")
        self.g.merge_entities("Robert Kane", "Bob Kane")
        node = self.g.store.find_node("Robert Kane")
        current = self.g.store.edges(subject_id=node.id, current_only=True)
        self.assertEqual(len(current), 1)                 # duplicate collapsed
        self.assertEqual(current[0].id, r1.edges_written[0])  # oldest kept
        self.assertEqual(len(current[0].episodes), 2)     # provenance merged
        dupe = self.g.store.get_edge(r2.edges_written[0])
        self.assertEqual(dupe.superseded_by, current[0].id)  # kept, not deleted

    def test_merge_resolves_functional_conflict_newest_wins(self):
        self.g.ingest("Robert Kane works at Acme Corp")
        time.sleep(1.1)
        r2 = self.g.ingest("Bob Kane works at Globex")
        self.g.merge_entities("Robert Kane", "Bob Kane")
        node = self.g.store.find_node("Bob Kane")
        current = self.g.store.edges(
            subject_id=node.id, predicate="works_at", current_only=True)
        self.assertEqual(len(current), 1)
        self.assertEqual(current[0].id, r2.edges_written[0])


class TestLinkAnalysis(unittest.TestCase):
    def setUp(self):
        self.g = LivingGraph()
        self.g.ingest("Alice works at Acme Corp. Acme Corp is based in Berlin.")
        self.g.ingest("Bob works at Globex. Acme Corp partnered with Globex.")

    def tearDown(self):
        self.g.close()

    def test_path_connects_entities_through_facts(self):
        hops = self.g.path("Alice", "Bob")
        self.assertEqual(len(hops), 3)  # Alice→Acme, Acme→Globex, Globex←Bob
        labels = [hops[0]["from"].label] + [h["to"].label for h in hops]
        self.assertEqual(labels, ["Alice", "Acme Corp", "Globex", "Bob"])

    def test_path_respects_current_only(self):
        self.g.ingest("Alice left Acme Corp")
        self.assertEqual(self.g.path("Alice", "Bob"), [])
        # expired edges still connect when history traversal is requested
        self.assertEqual(len(self.g.path("Alice", "Bob", current_only=False)), 3)

    def test_no_path(self):
        self.g.ingest("Zed lives in Oslo")
        self.assertEqual(self.g.path("Alice", "Zed"), [])


class TestChanges(unittest.TestCase):
    def test_diff_over_record_time_window(self):
        g = LivingGraph()
        g.ingest("Alice works at Acme Corp")
        checkpoint = utcnow()
        time.sleep(1.1)
        g.ingest("Alice works at Globex")
        delta = g.changes(checkpoint)
        self.assertEqual(len(delta["learned"]), 1)       # the Globex edge
        self.assertEqual(len(delta["invalidated"]), 1)   # the Acme edge
        acme = g.store.find_node("Acme Corp")
        self.assertEqual(delta["invalidated"][0].object_id, acme.id)
        g.close()


class TestExplainability(unittest.TestCase):
    def setUp(self):
        self.g = LivingGraph()

    def tearDown(self):
        self.g.close()

    def test_explain_grounds_edge_in_episode(self):
        report = self.g.ingest("Bob lives in Paris", source="chat:bob")
        story = self.g.explain(report.edges_written[0])
        self.assertEqual(story["status"], "current")
        self.assertIn("Bob", story["fact"])
        self.assertEqual(story["grounding"]["episodes"][0]["source"], "chat:bob")
        self.assertIn("Bob lives in Paris", story["grounding"]["snippet"])

    def test_explain_shows_supersession(self):
        r1 = self.g.ingest("Bob lives in Paris")
        self.g.ingest("Bob moved to Lisbon")
        story = self.g.explain(r1.edges_written[0])
        self.assertEqual(story["status"], "expired")
        self.assertIn("Lisbon", story["superseded_by"]["fact"])


class TestExports(unittest.TestCase):
    def test_exports_write_files(self):
        import os, tempfile
        from living_graph.export import export_html, export_obsidian
        g = LivingGraph()
        g.ingest("Alice works at Acme Corp")
        g.ingest("Alice works at Globex")
        with tempfile.TemporaryDirectory() as d:
            n = export_obsidian(g, os.path.join(d, "vault"))
            self.assertEqual(n, 3)
            with open(os.path.join(d, "vault", "Alice.md")) as f:
                alice = f.read()
            self.assertIn("[[Globex]]", alice)
            self.assertIn("History (expired facts", alice)
            self.assertIn("[[Acme Corp]]", alice)
            path = export_html(g, os.path.join(d, "graph.html"))
            with open(path) as f:
                html = f.read()
            self.assertIn("Living Knowledge Graph", html)
            self.assertIn("works_at", html)
        g.close()


if __name__ == "__main__":
    unittest.main()
