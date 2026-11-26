"""DecodeRx: medication lookup by name, code or photo, using Claude on Amazon Bedrock.

Credentials come from the AWS default chain (the EC2 instance role in production), so no API key is stored.
"""
import base64
import io
import logging
import os
import re
import time
from collections import defaultdict, deque

import anthropic
from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request
from PIL import Image, ImageOps
from werkzeug.middleware.proxy_fix import ProxyFix

load_dotenv()

MODEL = os.environ.get("DECODERX_MODEL", "us.anthropic.claude-haiku-4-5-20251001-v1:0")
REGION = os.environ.get("DECODERX_AWS_REGION", "us-east-1")
RATE_LIMIT = int(os.environ.get("DECODERX_RATE_LIMIT", "30"))  # model calls per IP per hour
MAX_IMAGE_SIDE = 1568

application = Flask(__name__)
application.wsgi_app = ProxyFix(application.wsgi_app, x_for=1, x_proto=1, x_host=1, x_prefix=1)
application.config["MAX_CONTENT_LENGTH"] = 10 * 1024 * 1024

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("decoderx")
client = anthropic.AnthropicBedrock(aws_region=REGION)

FIELDS = {
    "recognized": {"type": "boolean", "description": "False if the input does not match a real medication."},
    "name": {"type": "string", "description": "Most likely medication name, with strength if known."},
    "manufacturer": {"type": "string"},
    "purpose": {"type": "string", "description": "One or two sentences."},
    "dosage": {"type": "string", "description": "Typical adult dosing, stated generally."},
    "composition": {"type": "array", "items": {
        "type": "object", "additionalProperties": False, "required": ["compound", "amount"],
        "properties": {"compound": {"type": "string"}, "amount": {"type": "string"}},
    }},
    "side_effects": {"type": "array", "items": {"type": "string"}},
    "interactions": {"type": "array", "items": {"type": "string"}},
    "storage": {"type": "string"},
    "cost_and_alternatives": {"type": "string"},
    "notes": {"type": "string"},
    "similar": {"type": "array", "description": "Up to 6 relevant related medications.", "items": {
        "type": "object", "additionalProperties": False, "required": ["name", "category", "relation"],
        "properties": {
            "name": {"type": "string"},
            "category": {"type": "string"},
            "relation": {"type": "string", "enum": ["Brand name", "Generic", "Same class", "Alternative"]},
        },
    }},
}

# strict mode makes the model fill every field instead of the bare minimum.
MEDICATION_TOOL = {
    "name": "medication_info",
    "description": "Complete reference information about one medication. Fill every field.",
    "strict": True,
    "input_schema": {"type": "object", "additionalProperties": False, "required": list(FIELDS), "properties": FIELDS},
}

EXPLAIN_SYSTEM = (
    "You are a clinical pharmacist assistant providing general reference information. "
    "Identify the most likely real-world medication for the name or code given and describe it accurately and concisely. "
    "Each list should have at most 6 short items. If the input is not a medication, set recognized to false."
)

IDENTIFY_PROMPT = (
    "Read the most prominent medication name or imprint code visible in this image (packaging, label or pill). "
    "Reply with only that name or code, with no dosage or manufacturer unless it is part of the name. "
    "If nothing is readable, reply with UNKNOWN."
)

_calls = defaultdict(deque)


def rate_limited():
    """Simple per-IP sliding window; approximate because each gunicorn worker keeps its own counts."""
    now, window = time.time(), _calls[request.remote_addr]
    while window and now - window[0] > 3600:
        window.popleft()
    if len(window) >= RATE_LIMIT:
        return True
    window.append(now)
    return False


def normalize(raw):
    clean = re.sub(r"[^A-Za-z0-9 \-]", "", raw or "").strip()[:60]
    match = re.fullmatch(r"([A-Za-z]+)(\d+)", clean)
    return f"{match.group(1)}-{match.group(2)}".upper() if match else clean


def explain(term):
    response = client.messages.create(
        model=MODEL,
        max_tokens=2000,
        system=EXPLAIN_SYSTEM,
        tools=[MEDICATION_TOOL],
        tool_choice={"type": "tool", "name": "medication_info"},
        messages=[{"role": "user", "content": f"Medication name or code: {term}"}],
    )
    log.info("explain %r: %s in / %s out tokens", term, response.usage.input_tokens, response.usage.output_tokens)
    return next(block.input for block in response.content if block.type == "tool_use")


def identify(image_bytes):
    image = ImageOps.exif_transpose(Image.open(io.BytesIO(image_bytes))).convert("RGB")
    image.thumbnail((MAX_IMAGE_SIDE, MAX_IMAGE_SIDE))
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=85)
    response = client.messages.create(
        model=MODEL,
        max_tokens=40,
        messages=[{
            "role": "user",
            "content": [
                {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                             "data": base64.b64encode(buffer.getvalue()).decode()}},
                {"type": "text", "text": IDENTIFY_PROMPT},
            ],
        }],
    )
    return response.content[0].text.strip()


def lookup(term):
    info = explain(term)
    if not info.get("recognized", True):
        return jsonify({"error": f"No medication found for \"{term}\"."}), 404
    return jsonify({"query": term, "info": info})


@application.route("/")
def home():
    return render_template("index.html", initial_search=request.args.get("search", ""))


@application.route("/api/explain", methods=["POST"])
def explain_api():
    term = normalize((request.get_json(silent=True) or {}).get("code"))
    if not term:
        return jsonify({"error": "Enter a medication name or code."}), 400
    if rate_limited():
        return jsonify({"error": "Too many requests. Try again later."}), 429
    return lookup(term)


@application.route("/api/identify_pill", methods=["POST"])
def identify_api():
    upload = request.files.get("image")
    if not upload:
        return jsonify({"error": "No image provided."}), 400
    if rate_limited():
        return jsonify({"error": "Too many requests. Try again later."}), 429
    try:
        term = normalize(identify(upload.read()))
    except (OSError, ValueError):
        return jsonify({"error": "That file could not be read as an image."}), 400
    if not term or term.upper() == "UNKNOWN":
        return jsonify({"error": "No medication name or code could be read from the photo."}), 404
    return lookup(term)


@application.errorhandler(anthropic.APIError)
def model_error(error):
    log.error("Bedrock error: %s", error)
    return jsonify({"error": "The assistant is unavailable right now. Try again shortly."}), 502


@application.errorhandler(413)
def too_large(_error):
    return jsonify({"error": "Image is too large (10 MB max)."}), 413


if __name__ == "__main__":
    application.run(debug=True, host="0.0.0.0", port=int(os.environ.get("PORT", 5000)))
