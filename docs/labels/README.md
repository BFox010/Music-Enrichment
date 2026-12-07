# Labelling evidence

This folder holds the snapshot pin and generated evidence packets for genre
family and mood labelling. The packet manifest records the input hash, selection,
and each chunk's track IDs and SHA-256.

From the repository root, pin the tracks file to the commit you want to label.
Then build the whole library or select IDs from a CSV with a
`canonical_track_id` header.

```text
python scripts/build_label_packets.py --pin <commit-sha>
python scripts/build_label_packets.py --all
python scripts/build_label_packets.py --ids <selection.csv> --out <directory>
```

The default output is `docs/labels/packets/`. Use `--force` to replace generated
chunks and the manifest in a non-empty directory. Use `--allow-drift` to build
from a tracks file whose hash differs from the pin. The manifest records the
hash of the input used for the build.

Give labellers only the evidence packets. Existing mood labels, derived genres,
curation, and listening history are excluded. The Discogs `genres` field contains
release-level vendor evidence. Keep owner test answers outside the repository
until scoring.
