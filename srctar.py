# Packs the complete corresponding source of a core module (build.sh SOURCE_TARBALL): the upstream tree
# (a `git archive` tar) under <prefix>/upstream/ and our files under <prefix>/couchplays/, deterministically.
# Reads the upstream tar as data only (never extracts to disk or runs anything from it).
import io, sys, tarfile, gzip
up_path, out, prefix, here, *ours = sys.argv[1:]
up = tarfile.open(up_path, mode='r:')
members = []
for m in up.getmembers():
    if not m.isfile():
        continue
    members.append((f'{prefix}/upstream/{m.name}', up.extractfile(m).read(), m.mode & 0o111))
for rel in ours:
    with open(f'{here}/{rel}', 'rb') as f:
        members.append((f'{prefix}/couchplays/{rel}', f.read(), 0o111 if rel.endswith('.sh') else 0))
members.sort(key=lambda x: x[0])
buf = io.BytesIO()
with tarfile.open(fileobj=buf, mode='w', format=tarfile.USTAR_FORMAT) as t:
    for name, data, x in members:
        ti = tarfile.TarInfo(name)
        ti.size = len(data); ti.mtime = 0; ti.uid = ti.gid = 0; ti.uname = ti.gname = ''
        ti.mode = 0o644 | (0o111 if x else 0)
        t.addfile(ti, io.BytesIO(data))
with open(out, 'wb') as f:
    with gzip.GzipFile(filename='', mode='wb', fileobj=f, mtime=0, compresslevel=9) as g:
        g.write(buf.getvalue())
