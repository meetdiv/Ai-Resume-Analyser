"""AI Career Copilot - Resume-centric Groq architecture."""
import json
import os
import re
import time
import uuid
from io import BytesIO
from typing import Any

import PyPDF2
from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request, send_file
from groq import Groq

load_dotenv()
GROQ_API_KEY = os.getenv("GROQ_API_KEY")
GROQ_MODEL = "openai/gpt-oss-120b"
client = Groq(api_key=GROQ_API_KEY) if GROQ_API_KEY else None

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 10 * 1024 * 1024
app.config["SECRET_KEY"] = os.getenv("FLASK_SECRET_KEY", "dev-only-change-me")
os.makedirs("uploads", exist_ok=True)

# Server-side temporary candidate store. The browser receives only a profile_id.
# This avoids putting the full resume/profile in a cookie and lets all features
# reuse the same AI-generated profile. For a multi-instance production setup,
# replace this dict with Redis/database storage.
PROFILES: dict[str, dict] = {}
FEATURE_CACHE: dict[tuple[str, str, str], dict] = {}


def clean_json(text: str) -> str:
    text = (text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.I)
        text = re.sub(r"\s*```$", "", text)
    return text.strip()


def require_client():
    if client is None:
        raise RuntimeError("GROQ_API_KEY is not configured in .env")


def groq_json(prompt: str, schema: dict, retries: int = 2) -> dict:
    """Generate schema-constrained JSON with Groq GPT-OSS 120B."""
    require_client()
    last_error = None

    for attempt in range(retries + 1):
        try:
            response = client.chat.completions.create(
                model=GROQ_MODEL,
                messages=[
                    {
                        "role": "system",
                        "content": (
                            "You are a precise JSON-producing assistant. "
                            "Return only data matching the supplied JSON schema."
                        ),
                    },
                    {"role": "user", "content": prompt},
                ],
                response_format={
                    "type": "json_schema",
                    "json_schema": {
                        "name": "career_copilot_response",
                        "strict": True,
                        "schema": schema,
                    },
                },
                reasoning_effort="medium",
            )
            raw = clean_json(response.choices[0].message.content)
            result = json.loads(raw)
            if not isinstance(result, dict):
                raise RuntimeError("Groq returned an unexpected JSON format")
            return result
        except Exception as exc:
            last_error = exc
            status = str(exc)
            if attempt < retries and any(
                marker in status
                for marker in ("429", "500", "502", "503", "504", "UNAVAILABLE")
            ):
                time.sleep(2 * (attempt + 1))
                continue
            raise last_error


def groq_text(prompt: str) -> str:
    require_client()
    response = client.chat.completions.create(
        model=GROQ_MODEL,
        messages=[{"role": "user", "content": prompt}],
        reasoning_effort="medium",
    )
    return (response.choices[0].message.content or "").strip()


def extract_pdf(stream) -> str:
    reader = PyPDF2.PdfReader(stream)
    return "\n".join(page.extract_text() or "" for page in reader.pages).strip()


def extract_profile_links_from_pdf(stream) -> dict:
    """
    Extract GitHub/LinkedIn URLs deterministically from visible PDF text and
    hyperlink annotations. This prevents the LLM from incorrectly reporting
    links as missing when they are present in the source PDF.
    """
    stream.seek(0)
    reader = PyPDF2.PdfReader(stream)
    found = {"github": "", "linkedin": ""}

    def consider(url: str):
        if not isinstance(url, str):
            return
        url = url.strip().strip("()[]<>.,;")
        lower = url.lower()
        if not found["github"] and "github.com" in lower:
            found["github"] = url
        if not found["linkedin"] and "linkedin.com" in lower:
            found["linkedin"] = url

    for page in reader.pages:
        text = page.extract_text() or ""
        for url in re.findall(
            r"https?://[^\\s<>\\\"']+|(?:www\\.)?github\\.com/[^\\s<>\\\"']+|(?:www\\.)?linkedin\\.com/[^\\s<>\\\"']+",
            text,
            flags=re.IGNORECASE,
        ):
            consider(url)

        try:
            annotations = page.get("/Annots") or []
            for annotation in annotations:
                obj = annotation.get_object()
                action = obj.get("/A")
                if action:
                    uri = action.get("/URI")
                    if uri:
                        consider(str(uri))
        except Exception:
            # Link annotations are optional; text extraction is enough when
            # the PDF does not contain clickable link metadata.
            pass

    return found


def lst(value: Any) -> list:
    return value if isinstance(value, list) else []


def string(value: Any) -> str:
    return value if isinstance(value, str) else ""


RESUME_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "name": {"type": "string"}, "email": {"type": "string"}, "phone": {"type": "string"},
        "github": {"type": "string"}, "linkedin": {"type": "string"},
        "overall_rating": {"type": "number"}, "ats_score": {"type": "integer"},
        "career_level": {"type": "string"}, "summary": {"type": "string"},
        "strengths": {"type": "array", "items": {"type": "string"}},
        "weaknesses": {"type": "array", "items": {"type": "string"}},
        "ats_strengths": {"type": "array", "items": {"type": "string"}},
        "ats_improvements": {"type": "array", "items": {"type": "string"}},
        "missing_information": {"type": "array", "items": {"type": "string"}},
        "recommended_improvements": {"type": "array", "items": {"type": "string"}},
        "skills": {"type": "array", "items": {"type": "string"}},
        "education": {"type": "array", "items": {"type": "string"}},
        "experience": {"type": "array", "items": {"type": "string"}},
        "projects": {"type": "array", "items": {"type": "string"}},
        "certifications": {"type": "array", "items": {"type": "string"}},
    },
    "required": [
        "name", "email", "phone", "github", "linkedin", "overall_rating", "ats_score",
        "career_level", "summary", "strengths", "weaknesses", "ats_strengths", "ats_improvements",
        "missing_information", "recommended_improvements", "skills", "education", "experience",
        "projects", "certifications"
    ],
}

SKILL_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "found": {"type": "array", "items": {"type": "string"}},
        "missing": {"type": "array", "items": {"type": "string"}},
        "match_percentage": {"type": "integer"}, "role": {"type": "string"},
        "verdict": {"type": "string"},
        "priority_skills": {"type": "array", "items": {"type": "string"}},
        "recommendations": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["found", "missing", "match_percentage", "role", "verdict", "priority_skills", "recommendations"],
}

QUESTIONS_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "beginner": {"type": "array", "items": {"type": "string"}},
        "intermediate": {"type": "array", "items": {"type": "string"}},
        "advanced": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["beginner", "intermediate", "advanced"],
}

ROADMAP_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {"steps": {"type": "array", "items": {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "week": {"type": "integer"}, "title": {"type": "string"},
            "tasks": {"type": "array", "items": {"type": "string"}},
        }, "required": ["week", "title", "tasks"]
    }}},
    "required": ["steps"],
}


def normalize_profile(p: dict) -> dict:
    for k in ["name", "email", "phone", "github", "linkedin", "career_level", "summary"]:
        p[k] = string(p.get(k))
    for k in ["strengths", "weaknesses", "ats_strengths", "ats_improvements", "missing_information",
              "recommended_improvements", "skills", "education", "experience", "projects", "certifications"]:
        p[k] = lst(p.get(k))
    try: p["overall_rating"] = round(max(0, min(10, float(p.get("overall_rating", 0)))), 1)
    except (TypeError, ValueError): p["overall_rating"] = 0
    try: p["ats_score"] = max(0, min(100, int(p.get("ats_score", 0))))
    except (TypeError, ValueError): p["ats_score"] = 0
    return p


def analyze_resume(resume_text: str, detected_links: dict | None = None) -> dict:
    detected_links = detected_links or {}

    prompt = f"""
You are the core AI engine of an AI Career Copilot. Analyze this resume as a technical recruiter,
ATS specialist, and career coach.

Use ONLY evidence present in the resume. Never invent experience, skills, education, projects,
certifications, achievements, or links. If something is absent, return an empty value.

IMPORTANT LINK RULE:
The deterministic PDF parser found these links in the source document:
GitHub: {detected_links.get("github", "") or "not detected"}
LinkedIn: {detected_links.get("linkedin", "") or "not detected"}

If a GitHub or LinkedIn link is shown above, preserve it exactly in the corresponding
field. Do not replace a detected link with an empty value.

Return a complete candidate profile. overall_rating is 0-10. ats_score is 0-100 and is an
estimated ATS compatibility score, not a score from any specific vendor.

Evaluate content quality, structure, keyword relevance, technical skills, project evidence,
experience, completeness, readability, and career relevance. Give specific strengths,
weaknesses, missing information, and actionable improvements.

RESUME:
--------------------
{resume_text}
--------------------
"""
    profile = normalize_profile(groq_json(prompt, RESUME_SCHEMA))

    # Deterministic source-of-truth override for URLs.
    if detected_links.get("github"):
        profile["github"] = detected_links["github"]
    if detected_links.get("linkedin"):
        profile["linkedin"] = detected_links["linkedin"]

    return profile


def profile_for_prompt(p: dict) -> str:
    return json.dumps({
        "name": p.get("name"), "email": p.get("email"), "phone": p.get("phone"),
        "github": p.get("github"), "linkedin": p.get("linkedin"),
        "career_level": p.get("career_level"), "skills": p.get("skills", []),
        "education": p.get("education", []), "experience": p.get("experience", []),
        "projects": p.get("projects", []), "certifications": p.get("certifications", []),
        "strengths": p.get("strengths", []), "weaknesses": p.get("weaknesses", []),
        "recommended_improvements": p.get("recommended_improvements", []),
    }, ensure_ascii=False)


def get_profile(profile_id: str | None) -> dict:
    if not profile_id or profile_id not in PROFILES:
        raise RuntimeError("No active resume profile. Please upload a resume first.")
    return PROFILES[profile_id]


def skill_gap(profile: dict, role: str) -> dict:
    prompt = f"""Compare this candidate profile against the target role: {role}.
Use actual evidence only. Identify demonstrated skills, missing/high-priority skills, a realistic
match percentage, and concrete recommendations. Do not assume common skills are present.

CANDIDATE PROFILE:
{profile_for_prompt(profile)}"""
    r = groq_json(prompt, SKILL_SCHEMA)
    r["role"] = role
    r["found"] = lst(r.get("found")); r["missing"] = lst(r.get("missing")); r["priority_skills"] = lst(r.get("priority_skills")); r["recommendations"] = lst(r.get("recommendations"))
    r["verdict"] = string(r.get("verdict"))
    try: r["match_percentage"] = max(0, min(100, int(r.get("match_percentage", 0))))
    except (TypeError, ValueError): r["match_percentage"] = 0
    return r


def questions(profile: dict, role: str) -> dict:
    prompt = f"""Create personalized interview questions for a {role} candidate using the profile below.
Generate 5-8 questions at each level. Include resume/project-specific questions where evidence exists.
Beginner = fundamentals/resume verification; intermediate = practical implementation; advanced = deep
technical reasoning, architecture and tradeoffs. Never invent candidate experience.

PROFILE:
{profile_for_prompt(profile)}"""
    r = groq_json(prompt, QUESTIONS_SCHEMA)
    return {k: lst(r.get(k))[:8] for k in ["beginner", "intermediate", "advanced"]}


def roadmap(profile: dict, role: str, missing: list) -> list:
    prompt = f"""Create an exactly 8-week personalized learning roadmap for target role {role}.
Prioritize the candidate's missing skills. Include practical coding/building tasks, one portfolio/deployment
milestone, and realistic progression from the current level. Use the profile below.

MISSING/PRIORITY SKILLS:
{', '.join(missing)}

PROFILE:
{profile_for_prompt(profile)}"""
    r = groq_json(prompt, ROADMAP_SCHEMA)
    steps = []
    for i, s in enumerate(lst(r.get("steps"))[:8], 1):
        if isinstance(s, dict):
            steps.append({"week": i, "title": string(s.get("title")) or f"Week {i}", "tasks": lst(s.get("tasks"))[:5]})
    return steps


def chat(message: str, profile: dict | None) -> str:
    """
    Keep simple greetings local so they do not consume an LLM request and do
    not trigger an unnecessarily large resume-aware answer.
    """
    normalized = re.sub(r"[^a-z0-9\\s]", "", message.lower()).strip()
    greeting_words = {
        "hi", "hello", "hey", "hii", "hiii", "helo",
        "good morning", "good afternoon", "good evening",
    }

    if normalized in greeting_words:
        name = string((profile or {}).get("name")).strip()
        if name:
            return f"Hi {name}! 👋 I'm your AI Career Copilot. What would you like help with today?"
        return "Hi! 👋 I'm your AI Career Copilot. What would you like help with today?"

    context = profile_for_prompt(profile) if profile else "No resume uploaded."
    prompt = f"""You are an intelligent AI Career Copilot and technical assistant.

Help with:
- resume optimization
- career guidance
- skills and learning
- programming and software projects
- debugging
- technical interviews
- job preparation
- portfolio development

You ARE allowed to generate code when requested. For programming requests,
provide actual runnable code and a brief explanation.

CODE GENERATION FORMAT — IMPORTANT:
- Always put code inside fenced Markdown code blocks.
- ALWAYS specify the language after the opening fence, such as ```html, ```css,
  ```javascript, ```python, ```react, ```sql, etc.
- If the user asks for an HTML/CSS/JavaScript project, ALWAYS return THREE
  separate code blocks: HTML, CSS, and JavaScript. Never merge them into one
  HTML document unless the user explicitly asks for a single-file example.
- Put a short label before each block, for example:
  ### HTML
  ```html
  ...
  ```
  ### CSS
  ```css
  ...
  ```
  ### JavaScript
  ```javascript
  ...
  ```
- Keep explanations outside code blocks.
- Do not wrap multiple languages inside one code fence.
- Make the code complete and runnable when practical.

RESPONSE LENGTH:
- For a simple greeting or simple question, answer in 1-4 short sentences.
- Do not dump the entire resume analysis unless the user explicitly asks for it.
- Do not repeat the whole candidate profile.
- Only include detailed sections, tables, or long code when the user asks for them.

Use the candidate profile when relevant and never invent facts.
If the user asks about the candidate, use only the supplied profile.

CANDIDATE PROFILE:
{context}

USER:
{message}
"""
    return groq_text(prompt)


def cache_get(profile_id, feature, role):
    return FEATURE_CACHE.get((profile_id, feature, role))


def cache_put(profile_id, feature, role, value):
    FEATURE_CACHE[(profile_id, feature, role)] = value
    return value


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/test-groq")
def test_groq():
    try:
        return jsonify({"success": True, "response": groq_text("Reply with exactly: Groq connection successful")})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/upload", methods=["POST"])
def upload():
    if "resume" not in request.files:
        return jsonify({"error": "No file provided"}), 400
    file = request.files["resume"]
    if not file or not file.filename:
        return jsonify({"error": "No file selected"}), 400
    if not file.filename.lower().endswith(".pdf"):
        return jsonify({"error": "Only PDF files are supported"}), 400
    try:
        pdf_bytes = file.read()
        if not pdf_bytes:
            return jsonify({"error": "The uploaded file is empty."}), 400

        pdf_stream = BytesIO(pdf_bytes)
        text = extract_pdf(pdf_stream)
        if not text:
            return jsonify({"error": "Could not extract text from this PDF."}), 400

        detected_links = extract_profile_links_from_pdf(BytesIO(pdf_bytes))
        profile = analyze_resume(
            text,
            detected_links=detected_links,
        )  # THE ONLY Groq call caused by upload.
        profile_id = uuid.uuid4().hex
        PROFILES[profile_id] = profile
        # Keep only the newest 25 profiles in this simple in-memory store.
        if len(PROFILES) > 25:
            for old_id in list(PROFILES)[:-25]:
                PROFILES.pop(old_id, None)
        parsed = {k: profile.get(k) for k in ["name", "email", "phone", "skills", "education", "experience", "projects", "certifications", "github", "linkedin"]}
        ats = {"score": profile["ats_score"], "strengths": profile["ats_strengths"], "improvements": profile["ats_improvements"], "summary": profile["summary"], "overall_rating": profile["overall_rating"], "career_level": profile["career_level"]}
        return jsonify({"success": True, "profile_id": profile_id, "parsed": parsed, "ats": ats, "ai_analysis": profile})
    except Exception as e:
        print("Resume upload error:", str(e))
        return jsonify({"error": f"AI resume analysis failed: {str(e)}"}), 500


def profile_id_from(data):
    return data.get("profile_id") or request.headers.get("X-Profile-ID")


@app.route("/skill-gap", methods=["POST"])
def skill_gap_route():
    data = request.get_json(silent=True) or {}
    try:
        pid = profile_id_from(data); profile = get_profile(pid); role = string(data.get("role")) or "Software Developer"
        cached = cache_get(pid, "skill-gap", role)
        return jsonify(cached if cached else cache_put(pid, "skill-gap", role, skill_gap(profile, role)))
    except Exception as e:
        print("Skill gap error:", str(e))
        status = 429 if "429" in str(e) or "RESOURCE_EXHAUSTED" in str(e) else 500
        return jsonify({"error": str(e)}), status


@app.route("/interview-questions", methods=["POST"])
def interview_route():
    data = request.get_json(silent=True) or {}
    try:
        pid = profile_id_from(data); profile = get_profile(pid); role = string(data.get("role")) or "Software Developer"
        cached = cache_get(pid, "interview", role)
        return jsonify(cached if cached else cache_put(pid, "interview", role, questions(profile, role)))
    except Exception as e:
        print("Interview error:", str(e)); status = 429 if "429" in str(e) or "RESOURCE_EXHAUSTED" in str(e) else 500
        return jsonify({"error": str(e)}), status


@app.route("/roadmap", methods=["POST"])
def roadmap_route():
    data = request.get_json(silent=True) or {}
    try:
        pid = profile_id_from(data); profile = get_profile(pid); role = string(data.get("role")) or "Software Developer"
        missing = lst(data.get("missing_skills"))
        cached = cache_get(pid, "roadmap", role)
        return jsonify(cached if cached else cache_put(pid, "roadmap", role, roadmap(profile, role, missing)))
    except Exception as e:
        print("Roadmap error:", str(e)); status = 429 if "429" in str(e) or "RESOURCE_EXHAUSTED" in str(e) else 500
        return jsonify({"error": str(e)}), status


@app.route("/chat", methods=["POST"])
def chat_route():
    data = request.get_json(silent=True) or {}
    message = string(data.get("message")).strip()
    if not message: return jsonify({"error": "Message is required."}), 400
    try:
        profile = PROFILES.get(profile_id_from(data)) if profile_id_from(data) else None
        return jsonify({"response": chat(message, profile)})
    except Exception as e:
        print("Chat error:", str(e)); status = 429 if "429" in str(e) or "RESOURCE_EXHAUSTED" in str(e) else 500
        return jsonify({"error": str(e)}), status


@app.route("/download-report", methods=["POST"])
def download_report():
    data = request.get_json(silent=True) or {}
    pid = profile_id_from(data)
    profile = PROFILES.get(pid) if pid else None

    if not profile:
        return jsonify({"error": "No active resume profile."}), 400

    # Prefer the current frontend state and fall back to server-side caches.
    role = string(data.get("role")) or "Software Developer"
    skill_gap = data.get("skill_gap") or cache_get(pid, "skill-gap", role) or {}
    questions = data.get("questions") or cache_get(pid, "interview", role) or {}
    roadmap_data = data.get("roadmap") or cache_get(pid, "roadmap", role) or []

    lines = [
        "=" * 70,
        "AI CAREER COPILOT — CAREER REPORT",
        "=" * 70,
        "",
        f"Name: {profile['name']}",
        f"Resume Rating: {profile['overall_rating']}/10",
        f"ATS Compatibility: {profile['ats_score']}/100",
        f"Career Level: {profile['career_level']}",
        f"Email: {profile['email']}",
        f"Phone: {profile['phone']}",
        f"GitHub: {profile['github']}",
        f"LinkedIn: {profile['linkedin']}",
        "",
        "SUMMARY",
        profile["summary"],
        "",
        "STRENGTHS",
        *[f"+ {x}" for x in profile["strengths"]],
        "",
        "WEAKNESSES",
        *[f"- {x}" for x in profile["weaknesses"]],
        "",
        "ATS STRENGTHS",
        *[f"+ {x}" for x in profile["ats_strengths"]],
        "",
        "ATS IMPROVEMENTS",
        *[f"- {x}" for x in profile["ats_improvements"]],
        "",
        "RECOMMENDED IMPROVEMENTS",
        *[f"> {x}" for x in profile["recommended_improvements"]],
        "",
        "SKILLS",
        *[f"• {x}" for x in profile["skills"]],
        "",
        "EDUCATION",
        *[f"• {x}" for x in profile["education"]],
        "",
        "EXPERIENCE",
        *[f"• {x}" for x in profile["experience"]],
        "",
        "PROJECTS",
        *[f"• {x}" for x in profile["projects"]],
        "",
        "CERTIFICATIONS",
        *[f"• {x}" for x in profile["certifications"]],
    ]

    if skill_gap:
        lines += [
            "",
            "SKILL GAP ANALYSIS",
            f"Target Role: {skill_gap.get('role', role)}",
            f"Match: {skill_gap.get('match_percentage', 'N/A')}%",
            f"Verdict: {skill_gap.get('verdict', '')}",
            "Skills Found:",
            *[f"+ {x}" for x in skill_gap.get("found", [])],
            "Missing / Priority Skills:",
            *[f"- {x}" for x in skill_gap.get("missing", [])],
        ]

    if questions:
        lines += ["", "INTERVIEW QUESTIONS"]
        for level in ("beginner", "intermediate", "advanced"):
            lines.append("")
            lines.append(level.upper())
            lines.extend([f"Q: {q}" for q in questions.get(level, [])])

    if roadmap_data:
        lines += ["", "PERSONALISED LEARNING ROADMAP"]
        for step in roadmap_data:
            lines.append(f"Week {step.get('week', '?')}: {step.get('title', '')}")
            lines.extend([f"  -> {task}" for task in step.get("tasks", [])])

    buf = BytesIO("\n".join(lines).encode("utf-8"))
    buf.seek(0)
    return send_file(
        buf,
        as_attachment=True,
        download_name="career_report.txt",
        mimetype="text/plain",
    )


if __name__ == "__main__":
    if not GROQ_API_KEY:
        print("WARNING: GROQ_API_KEY is not configured.")
    app.run(debug=True, port=5000)