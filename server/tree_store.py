"""Postgres-backed storage and proof generation for complete Merkle subtrees."""

from typing import Protocol, Sequence

from .crypto import largest_pow2_less, node_hash


class NodeCursor(Protocol):
    def execute(self, query: str, params: tuple = ()) -> "NodeCursor": ...
    def fetchone(self) -> dict | None: ...


def _node(cursor: NodeCursor, level: int, position: int) -> bytes:
    result = cursor.execute(
        "SELECT hash FROM log.nodes WHERE level = %s AND pos = %s",
        (level, position),
    )
    row = result.fetchone()
    if row is None:
        raise LookupError(f"missing Merkle node at level {level}, position {position}")
    return bytes(row["hash"])


def append_leaf_nodes(cursor: NodeCursor, index: int, leaf: bytes) -> None:
    """Insert a leaf and each newly completed aligned subtree for its index."""
    if index < 0 or len(leaf) != 32:
        raise ValueError("invalid leaf index or hash")
    cursor.execute(
        "INSERT INTO log.nodes (level, pos, hash) VALUES (0, %s, %s)",
        (index, leaf),
    )
    current = leaf
    level = 0
    while (index >> level) & 1:
        left_position = (index >> level) - 1
        current = node_hash(_node(cursor, level, left_position), current)
        level += 1
        cursor.execute(
            "INSERT INTO log.nodes (level, pos, hash) VALUES (%s, %s, %s)",
            (level, index >> level, current),
        )


def subtree_root(cursor: NodeCursor, start: int, size: int) -> bytes:
    """Return MTH for a stored contiguous range using O(log(size)) node reads."""
    if start < 0 or size <= 0:
        raise ValueError("invalid subtree range")
    if size & (size - 1) == 0 and start % size == 0:
        return _node(cursor, size.bit_length() - 1, start // size)
    split = largest_pow2_less(size)
    return node_hash(
        subtree_root(cursor, start, split),
        subtree_root(cursor, start + split, size - split),
    )


def tree_root(cursor: NodeCursor, tree_size: int) -> bytes:
    if tree_size <= 0:
        raise ValueError("tree_size must be positive")
    blocks = []
    start = 0
    for level in reversed(range(tree_size.bit_length())):
        block_size = 1 << level
        if tree_size & block_size:
            blocks.append(subtree_root(cursor, start, block_size))
            start += block_size
    root = blocks[-1]
    for left in reversed(blocks[:-1]):
        root = node_hash(left, root)
    return root


def inclusion_path(cursor: NodeCursor, index: int, tree_size: int) -> list[bytes]:
    if tree_size <= 0 or index < 0 or index >= tree_size:
        raise ValueError("index is outside the tree")

    def walk(start: int, position: int, size: int) -> list[bytes]:
        if size == 1:
            return []
        split = largest_pow2_less(size)
        if position < start + split:
            return walk(start, position, split) + [
                subtree_root(cursor, start + split, size - split)
            ]
        return walk(start + split, position, size - split) + [
            subtree_root(cursor, start, split)
        ]

    return walk(0, index, tree_size)


def consistency_path(cursor: NodeCursor, old_size: int, new_size: int) -> list[bytes]:
    if old_size <= 0 or old_size > new_size:
        raise ValueError("invalid consistency range")

    def subproof(start: int, old_count: int, total_count: int, complete: bool) -> list[bytes]:
        if old_count == total_count:
            return [] if complete else [subtree_root(cursor, start, total_count)]
        split = largest_pow2_less(total_count)
        if old_count <= split:
            return subproof(start, old_count, split, complete) + [
                subtree_root(cursor, start + split, total_count - split)
            ]
        return subproof(start + split, old_count - split, total_count - split, False) + [
            subtree_root(cursor, start, split)
        ]

    return subproof(0, old_size, new_size, True)


def leaves_nodes(leaves: Sequence[bytes]) -> dict[tuple[int, int], bytes]:
    """Build the complete-node map for pure unit tests and offline seed tooling."""
    nodes: dict[tuple[int, int], bytes] = {}
    for index, leaf in enumerate(leaves):
        if len(leaf) != 32:
            raise ValueError("Merkle leaves must be 32 bytes")
        nodes[(0, index)] = leaf
        current = leaf
        level = 0
        while (index >> level) & 1:
            left = nodes[(level, (index >> level) - 1)]
            current = node_hash(left, current)
            level += 1
            nodes[(level, index >> level)] = current
    return nodes
