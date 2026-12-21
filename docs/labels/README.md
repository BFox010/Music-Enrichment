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

## Owner label sets

`gold/test_ids.csv` (150) and `gold/dev_ids.csv` (100) come from
`scripts/draw_label_sets.py`. The draw is seeded, so re-running it on the pinned
snapshot gives the same IDs. Each play band gets a fixed quota; within a band
the tracks are spread across period, listener band and G0 family.
`selection_prob` weights share estimates at scoring.

The test IDs are committed before anyone labels them. Test tracks never become
rubric anchors, review-queue items or development examples. The ten Q3 Hip-Hop
tracks are excluded from both sets.

## Rules for labellers

Give labellers only the evidence packets. Existing mood labels, derived genres,
curation, and listening history are excluded. The Discogs `genres` field contains
release-level vendor evidence. Keep owner test answers outside the repository
until scoring.

## Owner forms

`scripts/build_owner_form.py --ids <set>.csv --out <file>.xlsx` writes a blind
spreadsheet: artist, title, album, year and a play link, then answer columns
with drop-down lists from `scripts/label_vocab.py` (the rubric's vocabulary, one
copy). Rows are shuffled with a fixed seed. Write development forms anywhere;
write the **test** form outside the repository, and keep the answers there until
scoring (plan §6.2).

`packets/dev/` holds the development set's packets, built from the pinned
snapshot.

## Genre labels in use

`genre_labels.jsonl` holds one row per track: the main genre, an optional second
genre and subgenres, and the holiday tag. Phase 8 applies it
(`pipeline/genre_labels.py`); after editing it by hand, run
`python -m pipeline.genre_labels`.

`decided_by` says where each main genre came from:

| Value | Meaning |
|---|---|
| `owner` | the owner's own answer |
| `both` | Claude and GPT-6.3 Astra agreed, labelling separately |
| `astra`, `claude` | labelled by one of them only |
| `settled:astra`, `settled:claude` | they disagreed or needed a consistency fix; Claude settled it, and the suffix says whose answer stands |

On the 20 development songs where the owner named one genre, each model matched
17. That is the only accuracy check so far; the 150-song test set is unscored.
