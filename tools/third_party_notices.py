#!/usr/bin/env python3
"""Regenerates THIRD-PARTY-NOTICES.md from the installed npm packages and Cargo.lock.

Run from the repository root after `npm ci`:  python3 tools/third_party_notices.py
"""
import json
import os
import subprocess

COPYLEFT = ('GPL', 'AGPL', 'SSPL', 'EUPL', 'CC-BY-SA')


def npm_packages():
    out = subprocess.run(['npm', 'ls', '--omit=dev', '--all', '--parseable'], capture_output=True, text=True).stdout.split()
    pkgs = {}
    for d in out[1:]:
        try:
            pj = json.load(open(os.path.join(d, 'package.json')))
        except (OSError, ValueError):
            continue
        lic = pj.get('license') or pj.get('licenses') or 'UNKNOWN'
        if isinstance(lic, dict):
            lic = lic.get('type', 'UNKNOWN')
        if isinstance(lic, list):
            lic = ' OR '.join(x.get('type', str(x)) if isinstance(x, dict) else str(x) for x in lic)
        pkgs[(pj['name'], pj.get('version', ''))] = lic
    return pkgs


def cargo_packages():
    meta = json.loads(subprocess.run(['cargo', 'metadata', '--format-version', '1', '--manifest-path', 'src-tauri/Cargo.toml'],
                                     capture_output=True, text=True).stdout)
    ids = {n['id'] for n in meta['resolve']['nodes']}
    root = meta['resolve']['root']
    return {(p['name'], p['version']): p.get('license') or 'see crate' for p in meta['packages'] if p['id'] in ids and p['id'] != root}


def table(pkgs):
    rows = ['| Package | Version | License |', '|---|---|---|']
    rows += [f'| {n} | {v} | {l} |' for (n, v), l in sorted(pkgs.items(), key=lambda x: (x[0][0].lower(), x[0][1]))]
    return '\n'.join(rows)


def dictionary_licence():
    # The word lists ask for their notices in every copy. The three files differ only in name and date.
    with open('node_modules/dictionary-en/license') as f:
        text = f.read()
    return text[text.index('COPYRIGHT, SOURCES, and CREDITS:'):text.index('Build Date:')].rstrip()


def main():
    npm, cargo = npm_packages(), cargo_packages()
    flagged = [f'{n} {v}: {l}' for (n, v), l in {**npm, **cargo}.items()
               if any(c in l for c in COPYLEFT) and ' OR ' not in l]
    text = f"""# Third-party notices

ForgePad is MIT licensed (see `LICENSE`). It is built on the open-source packages below,
each under its own license; their license texts ship with each package (npm) or crate
(crates.io). All of them allow use in an MIT-licensed program. Where a package offers a
choice of licenses (for example "MIT OR Apache-2.0"), ForgePad uses it under MIT.

A few crates are under MPL-2.0 (a file-level license): they are used unmodified, and their
source is available from crates.io. The Linux AppImage also bundles system libraries such as
WebKitGTK and GTK, which are LGPL and dynamically linked, so they can be swapped as the LGPL
requires.

{'Packages flagged for review: ' + '; '.join(flagged) if flagged else 'No GPL, AGPL or other strong-copyleft packages are used.'}

## JavaScript packages (bundled into the app)

{table(npm)}

## Rust crates (compiled into the app)

{table(cargo)}

## English dictionaries

The spelling dictionaries (`dictionary-en`, `dictionary-en-ca` and `dictionary-en-gb`) are made from SCOWL,
<http://wordlist.sourceforge.net>, and come with these notices:

```text
{dictionary_licence()}
```

## Adapted code

`src/minimap.js` is adapted from
[@replit/codemirror-minimap](https://github.com/replit/codemirror-minimap) 0.5.2 by Brady
Madden (Replit), under the MIT License:

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software
> and associated documentation files (the "Software"), to deal in the Software without
> restriction, including without limitation the rights to use, copy, modify, merge, publish,
> distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
> Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
> BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
> DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
"""
    open('THIRD-PARTY-NOTICES.md', 'w').write(text)
    print(f'{len(npm)} npm packages, {len(cargo)} crates, {len(flagged)} flagged')


if __name__ == '__main__':
    main()
