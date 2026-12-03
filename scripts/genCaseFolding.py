#!/usr/bin/env python3
"""Regenerates src/io/caseFolding.ts from CPython's str.casefold() (Unicode C + F folding).
The script asserts the Unicode version so the embedded table stays pinned."""
import sys, unicodedata
PINNED = '15.1.0'
if unicodedata.unidata_version != PINNED:
    sys.exit(f'Python Unicode data is {unicodedata.unidata_version}, expected {PINNED}')
pairs = [(cp, [ord(c) for c in chr(cp).casefold()]) for cp in range(0x110000)
         if not 0xD800 <= cp <= 0xDFFF and chr(cp).casefold() != chr(cp)]
print(';'.join(f"{cp:x}=" + ','.join(f"{m:x}" for m in ms) for cp, ms in pairs))
