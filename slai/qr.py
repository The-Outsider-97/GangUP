"""A small QR Code encoder (ISO/IEC 18004: byte mode, error correction level M, versions 1 to 10), for the joining address the host screen shows.

Copied from Chronos (GangUP has its own repository and imports nothing from there).

GangUP must work without the internet and without extra packages, and an address needs only this part of the standard. ``matrix(text)`` returns the modules as rows of
``"0"`` and ``"1"`` (``"1"`` is dark), without the quiet zone: whoever draws it leaves four light modules around it.
"""
from __future__ import annotations

ECC_PER_BLOCK = (10, 16, 26, 18, 24, 16, 18, 22, 22, 26)          # level M, versions 1..10
BLOCKS = (1, 1, 1, 2, 2, 4, 4, 4, 5, 5)
FORMAT_M = 0b00                                                    # the level's two bits in the format information


def _gf_multiply(x: int, y: int) -> int:
    z = 0
    for i in range(7, -1, -1):
        z = (z << 1) ^ ((z >> 7) * 0x11D)
        z ^= ((y >> i) & 1) * x
    return z


def _divisor(degree: int) -> list[int]:
    out = [0] * (degree - 1) + [1]
    root = 1
    for _ in range(degree):
        for j in range(degree):
            out[j] = _gf_multiply(out[j], root)
            if j + 1 < degree:
                out[j] ^= out[j + 1]
        root = _gf_multiply(root, 2)
    return out


def _remainder(data: list[int], divisor: list[int]) -> list[int]:
    out = [0] * len(divisor)
    for b in data:
        factor = b ^ out.pop(0)
        out.append(0)
        for i, c in enumerate(divisor):
            out[i] ^= _gf_multiply(c, factor)
    return out


def _raw_modules(version: int) -> int:
    """Modules left for data and error correction once every function pattern is drawn."""
    n = (16 * version + 128) * version + 64
    if version >= 2:
        align = version // 7 + 2
        n -= (25 * align - 10) * align - 55
        if version >= 7:
            n -= 36
    return n


def _data_codewords(version: int) -> int:
    return _raw_modules(version) // 8 - ECC_PER_BLOCK[version - 1] * BLOCKS[version - 1]


def _codewords(payload: bytes, version: int) -> list[int]:
    capacity = _data_codewords(version) * 8
    count_bits = 8 if version < 10 else 16
    bits = f"{0b0100:04b}{len(payload):0{count_bits}b}" + "".join(f"{b:08b}" for b in payload)
    bits += "0" * min(4, capacity - len(bits))
    bits += "0" * (-len(bits) % 8)
    data = [int(bits[i:i + 8], 2) for i in range(0, len(bits), 8)]
    pad = (0xEC, 0x11)
    data += [pad[i % 2] for i in range(capacity // 8 - len(data))]

    blocks, ecc_len = BLOCKS[version - 1], ECC_PER_BLOCK[version - 1]
    raw = _raw_modules(version) // 8
    short = raw // blocks - ecc_len
    long_from = blocks - raw % blocks
    divisor = _divisor(ecc_len)
    parts, eccs, at = [], [], 0
    for b in range(blocks):
        size = short + (1 if b >= long_from else 0)
        part = data[at:at + size]
        at += size
        parts.append(part)
        eccs.append(_remainder(part, divisor))
    out = [part[i] for i in range(short + 1) for part in parts if i < len(part)]
    return out + [ecc[i] for i in range(ecc_len) for ecc in eccs]


def _alignment(version: int) -> list[int]:
    if version == 1:
        return []
    count = version // 7 + 2
    step = (version * 4 + count * 2 + 1) // (count * 2 - 2) * 2
    size = version * 4 + 17
    return [6] + [size - 7 - i * step for i in range(count - 1)][::-1]


def _mask(mask: int, x: int, y: int) -> bool:
    return (((x + y) % 2, y % 2, x % 3, (x + y) % 3, (x // 3 + y // 2) % 2, x * y % 2 + x * y % 3, (x * y % 2 + x * y % 3) % 2, ((x + y) % 2 + x * y % 3) % 2)[mask]) == 0


def _penalty(m: list[list[bool]]) -> int:
    size, score = len(m), 0
    lines = m + [list(col) for col in zip(*m)]
    finder = ([True, False, True, True, True, False, True, False, False, False, False], [False, False, False, False, True, False, True, True, True, False, True])
    for line in lines:
        run = 1
        for i in range(1, size + 1):
            if i < size and line[i] == line[i - 1]:
                run += 1
                continue
            if run >= 5:
                score += run - 2
            run = 1
        score += 40 * sum(line[i:i + 11] in finder for i in range(size - 10))
    for y in range(size - 1):
        for x in range(size - 1):
            if m[y][x] == m[y][x + 1] == m[y + 1][x] == m[y + 1][x + 1]:
                score += 3
    dark = sum(map(sum, m))
    total = size * size
    return score + ((abs(dark * 20 - total * 10) + total - 1) // total - 1) * 10


def matrix(text: str) -> list[str]:
    payload = text.encode("utf-8")
    version = next((v for v in range(1, 11) if 4 + (8 if v < 10 else 16) + 8 * len(payload) <= _data_codewords(v) * 8), 0)
    if not version:
        raise ValueError("The address is too long for a QR code.")
    size = version * 4 + 17
    dark = [[False] * size for _ in range(size)]
    fixed = [[False] * size for _ in range(size)]

    def put(x: int, y: int, value: bool) -> None:
        dark[y][x], fixed[y][x] = value, True

    def bit(value: int, i: int) -> bool:
        return bool(value >> i & 1)

    for i in range(size):
        put(6, i, i % 2 == 0)
        put(i, 6, i % 2 == 0)
    for cx, cy in ((3, 3), (size - 4, 3), (3, size - 4)):                         # finder patterns with their light border
        for dy in range(-4, 5):
            for dx in range(-4, 5):
                if 0 <= cx + dx < size and 0 <= cy + dy < size:
                    put(cx + dx, cy + dy, max(abs(dx), abs(dy)) not in (2, 4))
    centres = _alignment(version)
    corner = {(6, 6), (6, size - 7), (size - 7, 6)}
    for cx in centres:
        for cy in centres:
            if (cx, cy) not in corner:
                for dy in range(-2, 3):
                    for dx in range(-2, 3):
                        put(cx + dx, cy + dy, max(abs(dx), abs(dy)) != 1)
    if version >= 7:
        rem = version
        for _ in range(12):
            rem = (rem << 1) ^ ((rem >> 11) * 0x1F25)
        info = version << 12 | rem
        for i in range(18):
            a, b = size - 11 + i % 3, i // 3
            put(a, b, bit(info, i))
            put(b, a, bit(info, i))

    def format_bits(mask: int) -> None:
        data = FORMAT_M << 3 | mask
        rem = data
        for _ in range(10):
            rem = (rem << 1) ^ ((rem >> 9) * 0x537)
        bits = (data << 10 | rem) ^ 0x5412
        for i in range(6):
            put(8, i, bit(bits, i))
        put(8, 7, bit(bits, 6))
        put(8, 8, bit(bits, 7))
        put(7, 8, bit(bits, 8))
        for i in range(9, 15):
            put(14 - i, 8, bit(bits, i))
        for i in range(8):
            put(size - 1 - i, 8, bit(bits, i))
        for i in range(8, 15):
            put(8, size - 15 + i, bit(bits, i))
        put(8, size - 8, True)

    format_bits(0)
    words = _codewords(payload, version)
    i = 0
    for right in range(size - 1, 0, -2):
        right -= 1 if right <= 6 else 0
        for vert in range(size):
            for x in (right, right - 1):
                y = size - 1 - vert if ((right + 1) & 2) == 0 else vert
                if not fixed[y][x] and i < len(words) * 8:
                    dark[y][x] = bit(words[i >> 3], 7 - (i & 7))
                    i += 1

    best: tuple[int, list[str]] | None = None
    for mask in range(8):
        format_bits(mask)
        trial = [[dark[y][x] != (not fixed[y][x] and _mask(mask, x, y)) for x in range(size)] for y in range(size)]
        score = _penalty(trial)
        if best is None or score < best[0]:
            best = (score, ["".join("1" if v else "0" for v in row) for row in trial])
    assert best is not None
    return best[1]
