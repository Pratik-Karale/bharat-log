import pytest

from server import tree_store
from server.crypto import (
    consistency_proof,
    inclusion_path,
    mth,
    verify_consistency,
    verify_inclusion,
)


class MemoryNodeCursor:
    def __init__(self, nodes=None):
        self.nodes = dict(nodes or {})
        self.row = None

    def execute(self, query, params=()):
        if query.startswith("SELECT hash FROM log.nodes"):
            self.row = {"hash": self.nodes.get((params[0], params[1]))}
            if self.row["hash"] is None:
                self.row = None
            return self
        if query.startswith("INSERT INTO log.nodes"):
            level, position, value = 0, params[0], params[1]
            if len(params) == 3:
                level, position, value = params
            self.nodes[(level, position)] = value
            self.row = None
            return self
        raise AssertionError(f"unexpected query: {query}")

    def fetchone(self):
        return self.row


def _leaves(count):
    return [bytes([index]) * 32 for index in range(1, count + 1)]


@pytest.mark.parametrize("size", range(1, 17))
def test_stored_tree_roots_and_inclusion_proofs_match_reference(size):
    leaves = _leaves(size)
    cursor = MemoryNodeCursor(tree_store.leaves_nodes(leaves))
    assert tree_store.tree_root(cursor, size) == mth(leaves)
    for index in range(size):
        path = tree_store.inclusion_path(cursor, index, size)
        assert path == inclusion_path(index, leaves)
        assert verify_inclusion(leaves[index], index, size, path, mth(leaves))


@pytest.mark.parametrize(
    ("old_size", "new_size"),
    [(old_size, new_size) for new_size in range(1, 17) for old_size in range(1, new_size + 1)],
)
def test_stored_consistency_proofs_match_reference(old_size, new_size):
    leaves = _leaves(new_size)
    cursor = MemoryNodeCursor(tree_store.leaves_nodes(leaves))
    path = tree_store.consistency_path(cursor, old_size, new_size)
    assert path == consistency_proof(old_size, leaves)
    assert verify_consistency(old_size, new_size, path, mth(leaves[:old_size]), mth(leaves))


def test_append_inserts_leaf_and_completed_parent_nodes():
    cursor = MemoryNodeCursor()
    leaves = _leaves(13)
    for index, leaf in enumerate(leaves):
        tree_store.append_leaf_nodes(cursor, index, leaf)
    assert tree_store.tree_root(cursor, len(leaves)) == mth(leaves)
    assert cursor.nodes == tree_store.leaves_nodes(leaves)
