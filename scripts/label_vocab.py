"""Label vocabulary from docs/labels/rubric_v0.md, the one copy forms and validators read.

Names are placeholders until the owner answers Q4; rename here and in the rubric
together.
"""

RUBRIC_VERSION = "v0"

FAMILIES = [
    "Hip-Hop", "R&B / Soul", "Pop", "Electronic / Dance", "Indie / Alternative",
    "Rock / Punk / Emo", "Metal / Hardcore", "Folk / Country / Singer-songwriter",
    "Jazz", "Other",
]
ABSTAIN = ["mixed", "unknown"]

# (energy, brightness) for each cell; rows high → low, columns dark → bright.
GRID = {
    "Aggressive": ("high", "dark"), "Driving": ("high", "neutral"), "Euphoric": ("high", "bright"),
    "Brooding": ("mid", "dark"), "Cruising": ("mid", "neutral"), "Feel-good": ("mid", "bright"),
    "Melancholy": ("low", "dark"), "Chill": ("low", "neutral"), "Warm": ("low", "bright"),
}
CELLS = list(GRID)

THEMES = [
    "love", "heartbreak", "flex", "party", "introspection", "struggle",
    "storytelling", "empowerment", "violence / death",
]
TEXTURES = ["heavy bass", "groovy", "dreamy", "acoustic", "double-time"]
TEMPO_FEEL = ["fast", "mid", "slow", "double_time"]
SURE = ["sure", "unsure"]
