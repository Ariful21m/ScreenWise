"""Generate fictional sample exports for ScreenWise (PubMed .nbib, Scopus .csv, IEEE .ris).

All records are invented for demonstration. DOIs use Crossref's test prefix 10.5555.
Run: python tools/make_sample_data.py  -> writes js/sample-data.js and samples/*.
"""
import csv, io, json, random
from pathlib import Path

random.seed(7)
ROOT = Path(__file__).resolve().parents[1]

DISEASES = ["diabetic retinopathy", "glaucoma", "breast cancer", "lung nodules", "skin melanoma", "Alzheimer's disease",
            "tuberculosis", "colorectal polyps", "cervical cancer", "knee osteoarthritis", "brain tumours", "COVID-19 pneumonia"]
MODALITIES = {"diabetic retinopathy": "fundus photographs", "glaucoma": "optical coherence tomography",
              "breast cancer": "mammograms", "lung nodules": "low-dose CT", "skin melanoma": "dermoscopy images",
              "Alzheimer's disease": "structural MRI", "tuberculosis": "chest radiographs",
              "colorectal polyps": "colonoscopy video", "cervical cancer": "Pap smear cytology",
              "knee osteoarthritis": "knee radiographs", "brain tumours": "multi-parametric MRI",
              "COVID-19 pneumonia": "chest CT"}
SURNAMES = ["Rahman", "Chen", "Okafor", "Silva", "Novak", "Haddad", "Kim", "Moreau", "Iyer", "Larsen", "Tanaka",
            "Mensah", "Petrov", "Garcia", "Hossain", "Weber", "Ali", "Costa", "Nguyen", "Fischer"]
INITIALS = ["A", "B", "M", "S", "J", "K", "L", "R", "T", "N", "F", "H"]
JOURNALS = ["Journal of Fictional Medical Imaging", "Example Transactions on Health Informatics",
            "Sample Reports in Radiology AI", "Demo Journal of Computational Pathology", "Illustrative Ophthalmology Letters"]

relevant_t = [
    "Vision transformer for early detection of {d} from {m}: a multicentre study",
    "Early diagnosis of {d} using a hybrid convolution-transformer network on {m}",
    "Self-supervised vision transformer pretraining improves early {d} screening on {m}",
    "Swin transformer based detection of early-stage {d} in {m}",
    "Attention maps of vision transformers localise early signs of {d} in {m}",
    "Data-efficient image transformers for early {d} detection in low-resource clinics",
]
irrelevant_t = [
    ("Convolutional neural network ensemble for {d} grading on {m}", "CNN only"),
    ("Transformer language models for summarising {d} clinical notes", "not imaging"),
    ("Vision transformers for remote-sensing crop classification", "not medical"),
    ("A survey of deep learning for {d}: a narrative review", "review"),
    ("Radiomics and random forests predict survival in advanced {d}", "not early detection"),
    ("Vision transformer detection of {d} lesions in a murine model", "animal study"),
]
ABS_REL = ("Background: Early detection of {d} improves outcomes, but expert review of {m} is limited. "
           "Methods: We trained a vision transformer on {n} {m} from {k} hospitals and evaluated early-stage cases. "
           "Results: The model achieved an AUROC of 0.{a} for early {d}, outperforming a convolutional baseline. "
           "Attention maps highlighted clinically relevant regions. Conclusion: Transformer models can support early "
           "screening of {d}.")
ABS_IRR = {
    "CNN only": "We propose an ensemble of convolutional neural networks to grade {d} severity from {m}. "
                "The ensemble reached a kappa of 0.{a} on a public dataset.",
    "not imaging": "We fine-tune a transformer language model to summarise free-text clinical notes of patients with {d}. "
                   "Summaries were rated by clinicians for factual accuracy.",
    "not medical": "We apply vision transformers to multispectral satellite images to classify crop types across seasons.",
    "review": "This narrative review summarises deep learning methods for {d} published over the last decade and "
              "discusses open challenges.",
    "not early detection": "Using radiomic features from {m}, random forests predicted overall survival in patients "
                           "with advanced {d}.",
    "animal study": "We trained a vision transformer to detect {d} lesions in imaging of genetically modified mice.",
}


def authors():
    return [f"{random.choice(SURNAMES)}, {random.choice(INITIALS)}." for _ in range(random.randint(2, 6))]


records = []
k = 0
for d in DISEASES:
    m = MODALITIES[d]
    for tmpl in random.sample(relevant_t, 2):
        k += 1
        records.append(dict(title=tmpl.format(d=d, m=m), abstract=ABS_REL.format(d=d, m=m, n=random.randint(800, 20000),
                            k=random.randint(2, 9), a=random.randint(84, 97)), relevant=True))
    for tmpl, why in random.sample(irrelevant_t, 3):
        k += 1
        records.append(dict(title=tmpl.format(d=d, m=m), abstract=ABS_IRR[why].format(d=d, m=m, a=random.randint(60, 89)),
                            relevant=False, why=why))
# drop exact repeats of generic titles (e.g. crop classification appears once)
seen, uniq = set(), []
for r in records:
    if r["title"] in seen:
        continue
    seen.add(r["title"])
    uniq.append(r)
records = uniq
for i, r in enumerate(records):
    r["doi"] = f"10.5555/screenwise.demo.{i + 1:03d}"
    r["year"] = str(random.randint(2021, 2026))
    r["journal"] = random.choice(JOURNALS)
    r["authors"] = authors()
    r["keywords"] = ["vision transformer", "deep learning"] if r["relevant"] else ["deep learning"]

random.shuffle(records)
n = len(records)
pubmed = records[: int(n * 0.45)]
scopus = records[int(n * 0.35): int(n * 0.85)]   # overlaps PubMed -> duplicates
ieee = records[int(n * 0.8):]                     # overlaps Scopus -> duplicates
ieee = [dict(r) for r in ieee]
for r in ieee[:3]:                                # IEEE copies without DOI and with a one-letter typo
    r["doi"] = ""
    longest = max(r["title"].split(), key=len)
    r["title"] = r["title"].replace(longest, longest[:3] + longest[4:], 1)
for r in ieee[3:4]:                               # IEEE copy without DOI, different capitalisation and punctuation
    r["doi"] = ""
    r["title"] = r["title"].upper() + "."

nbib = []
for i, r in enumerate(pubmed):
    lines = [f"PMID- demo-{i + 1:03d}", f"TI  - {r['title']}", f"AB  - {r['abstract']}"]
    lines += [f"FAU - {a}" for a in r["authors"]]
    lines += [f"DP  - {r['year']} Mar", f"JT  - {r['journal']}", f"LID - {r['doi']} [doi]"]
    lines += [f"OT  - {kw}" for kw in r["keywords"]]
    nbib.append("\n".join(lines))
nbib_text = "\n\n".join(nbib) + "\n"

buf = io.StringIO()
w = csv.writer(buf)
w.writerow(["Authors", "Title", "Year", "Source title", "DOI", "Abstract", "Author Keywords", "EID"])
for i, r in enumerate(scopus):
    w.writerow(["; ".join(r["authors"]), r["title"].upper() if i % 9 == 0 else r["title"], r["year"], r["journal"],
                ("https://doi.org/" + r["doi"]) if i % 5 == 0 else r["doi"], r["abstract"], "; ".join(r["keywords"]),
                f"2-s2.0-85{i:09d}"])
csv_text = buf.getvalue()

ris = []
for r in ieee:
    lines = ["TY  - JOUR", f"TI  - {r['title']}"] + [f"AU  - {a}" for a in r["authors"]]
    lines += [f"PY  - {r['year']}", f"JO  - {r['journal']}"] + ([f"DO  - {r['doi']}"] if r["doi"] else [])
    lines += [f"AB  - {r['abstract']}"] + [f"KW  - {kw}" for kw in r["keywords"]] + ["ER  - "]
    ris.append("\n".join(lines))
ris_text = "\n\n".join(ris) + "\n"

(ROOT / "samples").mkdir(exist_ok=True)
(ROOT / "samples" / "pubmed-demo.nbib").write_text(nbib_text)
(ROOT / "samples" / "scopus-demo.csv").write_text(csv_text)
(ROOT / "samples" / "ieee-demo.ris").write_text(ris_text)
js = ("// Fictional demo exports generated by tools/make_sample_data.py. Not real publications.\n"
      "window.SW_SAMPLES = " + json.dumps([
          {"name": "pubmed-demo.nbib", "database": "PubMed", "text": nbib_text},
          {"name": "scopus-demo.csv", "database": "Scopus", "text": csv_text},
          {"name": "ieee-demo.ris", "database": "IEEE Xplore", "text": ris_text},
      ], indent=0) + ";\n")
(ROOT / "js" / "sample-data.js").write_text(js)
truth = {"unique_records": n, "relevant": sum(r["relevant"] for r in records),
         "pubmed": len(pubmed), "scopus": len(scopus), "ieee": len(ieee),
         "total": len(pubmed) + len(scopus) + len(ieee)}
(ROOT / "samples" / "truth.json").write_text(json.dumps(truth, indent=2))
print(truth)
