#!/usr/bin/env python3
"""
Generates EdFirst's sample course assets.

Everything here is original material written for this project: a short
statistics lesson, a PDF carrying a structured table and a labelled chart, and
a slide-based lecture video with a matching transcript. Re-running it is
idempotent — the same inputs produce the same files.
"""
import json
import os
import subprocess
import sys
import textwrap

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (Image, PageBreak, Paragraph, SimpleDocTemplate,
                                Spacer, Table, TableStyle)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "seed", "assets")
os.makedirs(OUT, exist_ok=True)

INK = colors.HexColor("#1e2a4a")
INDIGO = colors.HexColor("#4f46e5")
TEAL = colors.HexColor("#0d9488")

# The single source of truth for the sample data. The table in the PDF, the
# chart, the chart's stored analysis and the seeded quiz answers all derive
# from this, so the demo cannot drift out of agreement with itself.
COHORTS = [
    {"cohort": "Morning",      "learners": 48, "median_study_min": 35, "mean_score": 71},
    {"cohort": "Afternoon",    "learners": 52, "median_study_min": 28, "mean_score": 66},
    {"cohort": "Evening",      "learners": 61, "median_study_min": 42, "mean_score": 78},
    {"cohort": "Weekend-only", "learners": 24, "median_study_min": 19, "mean_score": 58},
]


def chart_png(path):
    fig, ax = plt.subplots(figsize=(6.4, 3.6), dpi=200)
    labels = [c["cohort"] for c in COHORTS]
    values = [c["mean_score"] for c in COHORTS]
    bars = ax.bar(labels, values, color=["#6366f1", "#818cf8", "#0d9488", "#f59e0b"])
    ax.set_title("Figure 1 — Mean quiz score by study cohort", fontsize=12, color="#1e2a4a", pad=12)
    ax.set_xlabel("Study cohort")
    ax.set_ylabel("Mean quiz score (%)")
    ax.set_ylim(0, 100)
    ax.spines[["top", "right"]].set_visible(False)
    ax.grid(axis="y", alpha=0.25)
    for bar, value in zip(bars, values):
        ax.annotate(f"{value}%", (bar.get_x() + bar.get_width() / 2, value),
                    ha="center", va="bottom", fontsize=10, color="#1e2a4a")
    fig.tight_layout()
    fig.savefig(path, bbox_inches="tight")
    plt.close(fig)


def chart_analysis(image_key):
    """The analysis demo-mode vision returns for this figure.

    Values here are read off the chart this script draws, so a tutor answer
    that cites them can be checked against the picture the student sees.
    """
    return {
        "visualId": "vis-sample-figure-1",
        "kind": "chart",
        "title": "Figure 1 — Mean quiz score by study cohort",
        "axes": {"x": "Study cohort", "y": "Mean quiz score (%)"},
        "legend": [],
        "units": "%",
        "values": [
            {"label": c["cohort"], "value": c["mean_score"], "uncertain": False}
            for c in COHORTS
        ],
        "trends": [
            "The Evening cohort scores highest, and also reports the highest median study time.",
            "The Weekend-only cohort scores lowest and reports the lowest median study time.",
            "Across these four cohorts, mean score moves in the same direction as median study time.",
        ],
        "description": (
            "A vertical bar chart comparing the mean quiz score of four study cohorts. "
            "Evening is highest at 78%, followed by Morning at 71%, Afternoon at 66%, "
            "and Weekend-only lowest at 58%. The y-axis runs from 0 to 100 percent."
        ),
        "imageKey": image_key,
        "uncertain": False,
    }


def build_pdf(path, chart_path):
    styles = getSampleStyleSheet()
    h1 = ParagraphStyle("h1", parent=styles["Heading1"], textColor=INK, fontSize=17, leading=21, spaceAfter=10)
    h2 = ParagraphStyle("h2", parent=styles["Heading2"], textColor=INDIGO, fontSize=13, leading=17, spaceBefore=14, spaceAfter=6)
    body = ParagraphStyle("body", parent=styles["BodyText"], fontSize=10.5, leading=15.5, spaceAfter=7, textColor=colors.HexColor("#22252b"))
    caption = ParagraphStyle("caption", parent=body, fontSize=9, textColor=colors.HexColor("#5b6172"), spaceBefore=4)

    doc = SimpleDocTemplate(
        path, pagesize=A4,
        leftMargin=22 * mm, rightMargin=22 * mm, topMargin=20 * mm, bottomMargin=20 * mm,
        title="Summarising and Comparing Distributions",
        author="EdFirst sample course",
        subject="An original sample lesson for the EdFirst demo course",
    )

    story = []
    story.append(Paragraph("Summarising and Comparing Distributions", h1))
    story.append(Paragraph(
        "A short reference lesson for the EdFirst sample course. It introduces the two questions "
        "you ask of any dataset — where is the centre, and how spread out is it — and then compares "
        "four groups of learners using both a table and a chart.", body))

    story.append(Paragraph("1 Why summarise a distribution?", h2))
    story.append(Paragraph(
        "A raw list of numbers is hard to reason about. Summarising replaces the list with a few "
        "values that answer specific questions. Two questions do most of the work. The first asks "
        "where the typical value sits, which is a question about centre. The second asks how far "
        "values fall from that typical value, which is a question about spread.", body))
    story.append(Paragraph(
        "Reporting a centre without a spread hides disagreement. Two classes can share an average "
        "score of 70 while one has every learner near 70 and the other is split between 45 and 95. "
        "The averages match; the teaching problem does not.", body))

    story.append(Paragraph("2 Measures of centre", h2))
    story.append(Paragraph(
        "The mean is the sum of all values divided by how many values there are. "
        "The median is the middle value once the data are sorted, with the average of the two "
        "middle values used when the count is even.", body))
    story.append(Paragraph("mean = (x1 + x2 + ... + xn) / n", body))
    story.append(Paragraph(
        "An outlier is a value that sits far away from the rest of the data. The mean is pulled "
        "toward an outlier, while the median is barely affected by one. "
        "Skew is the tendency of a distribution to stretch further on one side than the other.", body))
    story.append(Paragraph(
        "This is why the median is preferred over the mean for skewed data: it resists the pull of "
        "an outlier and keeps describing the bulk of the learners rather than the extreme.", body))

    story.append(PageBreak())
    story.append(Paragraph("3 Measures of spread", h2))
    story.append(Paragraph(
        "The range is the largest value minus the smallest, which makes it sensitive to a single "
        "extreme point. A quartile is one of the three cut points that divide sorted data into four "
        "equal parts. The interquartile range is the distance between the first and third quartiles, "
        "and it therefore describes the middle half of the data.", body))
    story.append(Paragraph(
        "The standard deviation is the typical distance of a value from the mean. "
        "It is reported in the same units as the data, which is what makes it easy to interpret.", body))
    story.append(Paragraph("s = sqrt( sum (xi - mean)^2 / (n - 1) )", body))
    story.append(Paragraph(
        "Worked example. Two learners score 40 and 80, and two more score 59 and 61. Both pairs have "
        "a mean of 60. The first pair has a standard deviation of about 28 and the second about 1.4. "
        "The centre is identical and the spread is not, so the two pairs need different responses.", body))

    story.append(Paragraph("4 Comparing four study cohorts", h2))
    story.append(Paragraph(
        "The table below summarises four cohorts drawn from one course. Each row reports how many "
        "learners the cohort contains, the median time they spend studying each day, and the mean "
        "score they achieve on the end-of-unit quiz.", body))

    table_data = [["Cohort", "Learners", "Median study time (min/day)", "Mean quiz score (%)"]]
    for c in COHORTS:
        table_data.append([c["cohort"], str(c["learners"]), str(c["median_study_min"]), str(c["mean_score"])])

    table = Table(table_data, colWidths=[38 * mm, 24 * mm, 54 * mm, 40 * mm], hAlign="LEFT")
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eef2ff")),
        ("TEXTCOLOR", (0, 0), (-1, 0), INK),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 9.5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#c7cbd8")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    story.append(Spacer(1, 4))
    story.append(table)
    story.append(Paragraph("Table 1 — Study time and quiz performance by cohort.", caption))

    story.append(PageBreak())
    story.append(Paragraph("5 The same comparison as a chart", h2))
    story.append(Paragraph(
        "The chart below plots the final column of Table 1. A chart makes the ordering obvious at a "
        "glance, while the table keeps the exact values available.", body))
    story.append(Spacer(1, 6))
    story.append(Image(chart_path, width=150 * mm, height=84 * mm))
    story.append(Paragraph(
        "Figure 1 — Mean quiz score by study cohort. The y-axis is the mean quiz score in percent.", caption))
    story.append(Paragraph(
        "Read the chart together with the table. The Evening cohort has both the highest median "
        "study time and the highest mean score, and the Weekend-only cohort is lowest on both. "
        "That is an association, not a demonstration that studying longer causes higher scores: "
        "these cohorts were not assigned at random, and a learner chooses when to study.", body))

    story.append(Paragraph("6 Key takeaways", h2))
    for line in [
        "Always report a centre together with a spread.",
        "The median and the interquartile range resist outliers; the mean and the standard deviation do not.",
        "A table preserves exact values and a chart makes ordering visible, so use both.",
        "An association between two columns is not on its own evidence that one causes the other.",
    ]:
        story.append(Paragraph(f"• {line}", body))

    doc.build(story)


VIDEO_SLIDES = [
    ("Reading a box plot", "EdFirst sample course · Lecture 3",
     "Welcome to lecture three of the sample course. In this short lecture we read a box plot and say exactly what each part of it stands for."),
    ("What a box plot shows", "Five numbers, one picture",
     "A box plot draws five numbers. The minimum, the first quartile, the median, the third quartile, and the maximum. Together those five numbers describe a whole distribution."),
    ("The box", "First quartile to third quartile",
     "The box runs from the first quartile to the third quartile, so the box covers the middle half of the data. The width of that box is the interquartile range."),
    ("The line inside the box", "The median",
     "The line drawn inside the box marks the median. If that line sits nearer one end of the box than the other, the distribution is skewed toward the longer side."),
    ("The whiskers", "Reach and outliers",
     "The whiskers reach out to the most distant values that are still within one and a half interquartile ranges of the box. Anything beyond a whisker is plotted separately and treated as an outlier."),
    ("Comparing groups", "Why box plots are useful side by side",
     "Because every box plot uses the same five numbers, several of them can be placed side by side. Comparing the boxes compares the spread of the groups, and comparing the medians compares their centres."),
]


def slide_png(path, title, subtitle, index, total):
    fig = plt.figure(figsize=(12.8, 7.2), dpi=100)
    fig.patch.set_facecolor("#111a33")
    ax = fig.add_axes([0, 0, 1, 1])
    ax.axis("off")
    ax.text(0.07, 0.62, "\n".join(textwrap.wrap(title, 26)), fontsize=44, color="#ffffff",
            va="top", ha="left", family="DejaVu Sans", weight="bold")
    ax.text(0.07, 0.36, "\n".join(textwrap.wrap(subtitle, 44)), fontsize=22, color="#8fe3d8",
            va="top", ha="left", family="DejaVu Sans")
    ax.text(0.07, 0.10, "EdFirst · sample lecture", fontsize=14, color="#94a3c4", ha="left")
    ax.text(0.93, 0.10, f"{index}/{total}", fontsize=14, color="#94a3c4", ha="right")
    ax.add_patch(plt.Rectangle((0.07, 0.80), 0.12, 0.012, color="#6366f1", transform=ax.transAxes))
    fig.savefig(path, facecolor=fig.get_facecolor())
    plt.close(fig)


def seconds_to_vtt(t):
    h = int(t // 3600); m = int((t % 3600) // 60); s = t % 60
    return f"{h:02d}:{m:02d}:{s:06.3f}"


def build_video(mp4_path, vtt_path, transcript_json_path, seconds_per_slide=15):
    tmp = os.path.join(OUT, "_slides")
    os.makedirs(tmp, exist_ok=True)
    frames = []
    for i, (title, subtitle, _) in enumerate(VIDEO_SLIDES, start=1):
        p = os.path.join(tmp, f"slide-{i:02d}.png")
        slide_png(p, title, subtitle, i, len(VIDEO_SLIDES))
        frames.append(p)

    listing = os.path.join(tmp, "slides.txt")
    with open(listing, "w") as fh:
        for p in frames:
            fh.write(f"file '{os.path.basename(p)}'\nduration {seconds_per_slide}\n")
        fh.write(f"file '{os.path.basename(frames[-1])}'\n")

    total = seconds_per_slide * len(VIDEO_SLIDES)
    cmd = [
        "ffmpeg", "-v", "error", "-y",
        "-f", "concat", "-safe", "0", "-i", listing,
        "-f", "lavfi", "-i", f"anullsrc=channel_layout=mono:sample_rate=44100",
        "-vf", "format=yuv420p,scale=1280:720", "-r", "12",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "30",
        "-c:a", "aac", "-b:a", "48k", "-shortest", "-t", str(total),
        "-movflags", "+faststart", mp4_path,
    ]
    subprocess.run(cmd, cwd=tmp, check=True)

    cues, segments = [], []
    for i, (_, _, narration) in enumerate(VIDEO_SLIDES):
        start = i * seconds_per_slide
        end = start + seconds_per_slide
        cues.append(f"{seconds_to_vtt(start)} --> {seconds_to_vtt(end)}\n{narration}")
        segments.append({"startSec": start, "endSec": end, "text": narration})

    with open(vtt_path, "w") as fh:
        fh.write("WEBVTT\n\n" + "\n\n".join(cues) + "\n")
    with open(transcript_json_path, "w") as fh:
        json.dump(segments, fh, indent=2)

    for p in frames:
        os.remove(p)
    os.remove(listing)
    os.rmdir(tmp)
    return total


def build_text_lesson(path):
    with open(path, "w") as fh:
        fh.write(textwrap.dedent("""\
            # Describing one number well

            Before comparing two groups it is worth being precise about describing one.
            This short written lesson sets up the vocabulary the rest of the sample course uses.

            ## What a summary is for

            A summary answers a question you actually have. "What did a typical learner score"
            is a question about centre. "Did everyone do about the same" is a question about spread.
            Choosing a summary means choosing which of those questions you are answering.

            ## Centre

            The mean is the arithmetic average of the values.
            The median is the middle value of the sorted data.
            When a distribution is symmetric the two agree closely, and when it is skewed they part company.

            ## Spread

            The range is the distance between the smallest and largest values.
            The interquartile range is the distance between the first and third quartiles, covering the middle half.
            The standard deviation is the typical distance of a value from the mean.

            ## Choosing between them

            Use the mean and the standard deviation when the data are roughly symmetric and free of extreme values.
            Use the median and the interquartile range when the data are skewed or contain outliers.
            State which pair you used, because a reader cannot tell from the number alone.

            ## A worked example

            Example. Five learners study for 10, 12, 13, 14 and 61 minutes.
            The mean is 22 minutes and the median is 13 minutes.
            The single 61-minute session drags the mean above four of the five values, so the median is the honest summary here.
        """))


def main():
    chart_path = os.path.join(OUT, "figure-1-mean-score-by-cohort.png")
    pdf_path = os.path.join(OUT, "lesson-summarising-distributions.pdf")
    mp4_path = os.path.join(OUT, "lecture-reading-a-box-plot.mp4")
    vtt_path = os.path.join(OUT, "lecture-reading-a-box-plot.vtt")
    json_path = os.path.join(OUT, "lecture-reading-a-box-plot.transcript.json")
    text_path = os.path.join(OUT, "lesson-describing-one-number.md")

    chart_png(chart_path)
    build_pdf(pdf_path, chart_path)
    duration = build_video(mp4_path, vtt_path, json_path)
    build_text_lesson(text_path)

    manifest = {
        "cohorts": COHORTS,
        "chartAnalysis": chart_analysis("seed/figure-1-mean-score-by-cohort.png"),  # page assigned by the seeder from the detected figure region
        "videoDurationSec": duration,
        "files": {
            "pdf": os.path.basename(pdf_path),
            "chart": os.path.basename(chart_path),
            "video": os.path.basename(mp4_path),
            "vtt": os.path.basename(vtt_path),
            "transcript": os.path.basename(json_path),
            "text": os.path.basename(text_path),
        },
    }
    with open(os.path.join(OUT, "manifest.json"), "w") as fh:
        json.dump(manifest, fh, indent=2)

    for name in manifest["files"].values():
        p = os.path.join(OUT, name)
        print(f"{name:45s} {os.path.getsize(p):>10,} bytes")
    print(f"video duration: {duration}s")


if __name__ == "__main__":
    sys.exit(main())
