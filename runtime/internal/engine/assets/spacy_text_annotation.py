from __future__ import annotations

import json
from pathlib import Path

# @nimi-authority: rule.nimi.runtime.ai-provider.spacy-local-annotation

PROTOCOL = "nimi-text-annotate/1"
MAX_DOCUMENTS = 64
MAX_INPUT_BYTES = 512 * 1024
MAX_TOKENS = 65536
MAX_RESULT_BYTES = 16 * 1024 * 1024

# Runtime-admitted spaCy 3.8.x language pipelines. Model packages are loaded
# as data directories; their Python package entry points are never imported.
# Structural config.cfg, meta.json, and pipeline checks replace sample SHAs.
MEDIUM_LANGUAGES: dict[str, tuple[str, ...]] = {
    'de': ('tok2vec', 'parser'),
    'en': ('tok2vec', 'parser'),
    'es': ('tok2vec', 'parser'),
    'fr': ('tok2vec', 'parser'),
    'it': ('tok2vec', 'parser'),
    'ja': ('tok2vec', 'parser'),
    'ru': ('tok2vec', 'parser'),
    'zh': ('tok2vec', 'parser'),
}

TRANSFORMER_MODEL_SPECS: dict[str, tuple[str, tuple[str, ...]]] = {
    'en': ('core_web_trf', ('transformer', 'tagger', 'parser', 'ner')),
    'de': ('dep_news_trf', ('transformer', 'tagger', 'morphologizer', 'parser', 'lemmatizer')),
    'zh': ('core_web_trf', ('transformer', 'tagger', 'parser', 'ner')),
}


def admitted_languages(model_kind: str) -> set[str]:
    if model_kind == 'md':
        return set(MEDIUM_LANGUAGES)
    if model_kind == 'curated-trf':
        return set(TRANSFORMER_MODEL_SPECS)
    raise AnnotationError("AI_LOCAL_EXECUTION_LOAD_FAILED", "Annotation model kind is unsupported")


def is_supported_spacy_version(version: object) -> bool:
    if not isinstance(version, str) or not version.startswith("3.8."):
        return False
    patch = version[4:]
    if not patch:
        return False
    digits = patch.split(".", 1)[0].split("-", 1)[0].split("+", 1)[0]
    return digits.isdigit()


def parse_spacy_ini_sections(raw: bytes) -> dict[str, dict[str, str]]:
    if not raw:
        raise ValueError("Model configuration is empty")
    text = raw.decode("utf-8")
    sections: dict[str, dict[str, str]] = {}
    current_section = ""
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or line.startswith(";"):
            continue
        if line.startswith("[") and line.endswith("]"):
            name = line[1:-1].strip()
            if not name:
                raise ValueError("Model configuration contains an empty section header")
            current_section = name
            sections.setdefault(current_section, {})
            continue
        if not current_section or "=" not in line:
            raise ValueError("Model configuration syntax is invalid")
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if not key:
            raise ValueError("Model configuration contains an empty key")
        sections[current_section][key] = val
    if not sections:
        raise ValueError("Model configuration has no sections")
    return sections


def _unquote_ini(value: str | None) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError("Model configuration value is missing")
    try:
        parsed = json.loads(value)
        if isinstance(parsed, str):
            return parsed
    except json.JSONDecodeError:
        pass
    if len(value) >= 2 and value[0] == "'" and value[-1] == "'":
        return value[1:-1]
    raise ValueError("Model configuration string value is invalid")


def validate_model_structure(model_dir: Path, language: str, model_kind: str) -> None:
    if model_dir.is_symlink() or not model_dir.is_dir():
        raise ValueError("Model directory is invalid")
    config_path = model_dir / "config.cfg"
    meta_path = model_dir / "meta.json"
    if config_path.is_symlink() or not config_path.is_file() or meta_path.is_symlink() or not meta_path.is_file():
        raise ValueError("Model config.cfg or meta.json is missing")
    sections = parse_spacy_ini_sections(config_path.read_bytes())
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    if not isinstance(meta, dict):
        raise ValueError("Model metadata is invalid")
    if meta.get("lang") != language or not is_supported_spacy_version(meta.get("version")):
        raise ValueError("Model metadata does not match spaCy 3.8.x for its language")

    nlp = sections.get("nlp")
    if not nlp:
        raise ValueError("Model configuration is missing [nlp] section")
    if _unquote_ini(nlp.get("lang")) != language:
        raise ValueError("Model configuration language differs from request")
    pipeline = json.loads(nlp.get("pipeline", "null"))
    if not isinstance(pipeline, list) or not pipeline or any(not isinstance(item, str) for item in pipeline):
        raise ValueError("Model configuration pipeline is invalid")

    if model_kind == 'md':
        name = meta.get("name")
        if not isinstance(name, str) or not name.endswith("_md"):
            raise ValueError("Medium model metadata name is invalid")
        for required_component in MEDIUM_LANGUAGES[language]:
            if required_component not in pipeline:
                raise ValueError("Medium model configuration is missing required pipeline component: " + required_component)
        trf_section = sections.get("components.transformer")
        if trf_section and trf_section.get("factory") and _unquote_ini(trf_section.get("factory")) == "curated_transformer":
            raise ValueError("Curated transformer pipeline cannot run in medium annotation profile")
        tokenizer_rel = "tokenizer/cfg" if language in ("zh", "ja") else "tokenizer"
        required_files = (tokenizer_rel, "parser/model", "tok2vec/model", "vocab/strings.json")
    elif model_kind == 'curated-trf':
        expected_name, required_pipeline = TRANSFORMER_MODEL_SPECS[language]
        if meta.get("name") != expected_name:
            raise ValueError("Transformer model metadata name does not match its language pipeline")
        for required_component in required_pipeline:
            if required_component not in pipeline:
                raise ValueError("Transformer model configuration is missing required pipeline component: " + required_component)
        trf_section = sections.get("components.transformer")
        trf_model_section = sections.get("components.transformer.model")
        if not trf_section or _unquote_ini(trf_section.get("factory")) != "curated_transformer":
            raise ValueError("Model configuration is missing curated_transformer factory")
        if not trf_model_section or not _unquote_ini(trf_model_section.get("@architectures")).startswith("spacy-curated-transformers."):
            raise ValueError("Model configuration does not declare a spacy-curated-transformers architecture")
        tokenizer_rel = "tokenizer/cfg" if language == "zh" else "tokenizer"
        required_files = (tokenizer_rel, "transformer/cfg", "transformer/model", "tagger/model", "parser/model", "vocab/strings.json")
    else:
        raise ValueError("Annotation model kind is unsupported")

    for rel in required_files:
        path = model_dir / rel
        if path.is_symlink() or not path.is_file():
            raise ValueError("Model structure file missing: " + rel)


class AnnotationError(ValueError):
    def __init__(self, reason: str, detail: str):
        super().__init__(detail)
        self.reason = reason


def validate_input(language: str, texts: list[str], model_kind: str = 'md') -> None:
    if language not in admitted_languages(model_kind):
        raise AnnotationError("AI_INPUT_INVALID", "Unsupported annotation language")
    if not isinstance(texts, list) or not 1 <= len(texts) <= MAX_DOCUMENTS:
        raise AnnotationError("AI_INPUT_INVALID", "Annotation requires 1 to 64 documents")
    try:
        if any(not isinstance(text, str) for text in texts):
            raise ValueError("Documents must be strings")
        size = sum(len(text.encode("utf-8")) for text in texts)
    except (ValueError, UnicodeError) as error:
        raise AnnotationError("AI_INPUT_INVALID", "Documents must contain valid Unicode") from error
    if size > MAX_INPUT_BYTES:
        raise AnnotationError("AI_INPUT_INVALID", "Annotation input exceeds 512 KiB")


def load_pipeline(model_dir: Path, language: str, model_kind: str = 'md'):
    if language not in admitted_languages(model_kind):
        raise AnnotationError("AI_INPUT_INVALID", "Unsupported annotation language")
    try:
        validate_model_structure(model_dir, language, model_kind)
        import spacy

        spacy.require_cpu()
        pipeline = spacy.load(model_dir)
        if pipeline.lang != language or not pipeline.has_pipe("parser"):
            raise ValueError("Model has no admitted dependency parser")
        if model_kind == 'curated-trf' and not pipeline.has_pipe("transformer"):
            raise ValueError("Model has no admitted transformer pipe")
        return pipeline
    except Exception as error:
        raise AnnotationError("AI_LOCAL_EXECUTION_LOAD_FAILED", "Could not load the captured annotation pipeline") from error


# Offsets count Unicode scalar values, matching Python string indexing.
# Token and sentence end positions are exclusive. Array order is identity.
def project_document(doc) -> dict:
    if len(doc) and not all(doc.has_annotation(name, require_complete=True) for name in ("POS", "DEP", "SENT_START")):
        raise AnnotationError("AI_OUTPUT_INVALID", "Language pipeline returned incomplete syntax annotations")
    tokens = [{
        "text": token.text,
        "start": token.idx,
        "end": token.idx + len(token.text),
        "head_index": token.head.i,
        "part_of_speech": token.pos_,
        "dependency": token.dep_,
        "is_punctuation": token.is_punct,
    } for token in doc]
    sentences = [{"start_token": sent.start, "end_token": sent.end} for sent in doc.sents] if len(doc) else []
    return {"text": doc.text, "language": doc.lang_, "tokens": tokens, "sentences": sentences}


class AnnotationWorker:
    """Resident model state; the supervising Host owns admission and leases."""

    def __init__(self, model_kind: str = 'md'):
        admitted_languages(model_kind)
        self._model_kind = model_kind
        self._identity = None
        self._pipeline = None

    def run(self, model_dir: str, model_content_id: str, language: str, texts: list[str]) -> dict:
        validate_input(language, texts, self._model_kind)
        root = Path(model_dir)
        if not root.is_absolute() or not model_content_id:
            raise AnnotationError("AI_LOCAL_EXECUTION_LOAD_FAILED", "Captured model identity is required")
        identity = (str(root), model_content_id, language, self._model_kind)
        if identity != self._identity:
            self._pipeline = None
            self._identity = None
            pipeline = load_pipeline(root, language, self._model_kind)
            self._pipeline = pipeline
            self._identity = identity
        results = []
        count = 0
        try:
            for doc in self._pipeline.pipe(texts, batch_size=8):
                count += len(doc)
                if count > MAX_TOKENS:
                    raise AnnotationError("AI_OUTPUT_INVALID", "Annotation result exceeds 65536 tokens")
                results.append(project_document(doc))
        except AnnotationError:
            raise
        except Exception as error:
            raise AnnotationError("AI_LOCAL_EXECUTION_INFERENCE_FAILED", "Language analysis failed") from error
        result = {"documents": results}
        if len(json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > MAX_RESULT_BYTES:
            raise AnnotationError("AI_OUTPUT_INVALID", "Annotation result exceeds 16 MiB")
        return result


def probe_environment() -> None:
    import importlib.metadata
    import platform
    import struct
    import sys
    import sysconfig
    import numpy as np
    import spacy

    spacy.require_cpu()
    print(json.dumps({
        "python_version": platform.python_version(),
        "python_implementation": platform.python_implementation(),
        "python_cache_tag": sys.implementation.cache_tag,
        "python_soabi": sysconfig.get_config_var("SOABI") or "",
        "python_platform": sys.platform,
        "python_machine": platform.machine(),
        "python_pointer_bits": struct.calcsize("P") * 8,
        "torch_version": "",
        "cuda_abi": "",
        "device": "cpu",
        "device_name": "cpu",
        "allocation": float(np.ones(1, dtype=np.float32).sum()),
        "installed_distributions": sorted(
            f"{item.metadata['Name']}=={item.version}" for item in importlib.metadata.distributions()
        ),
    }))
