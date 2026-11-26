"""Normalize provider rates or estimate one request using Summar billing units."""
import argparse
import json
from decimal import Decimal, InvalidOperation
from pathlib import Path


def number(value):
    if isinstance(value, bool):
        raise ValueError("Expected a nonnegative number")
    result = Decimal(str(value))
    if not result.is_finite() or result < 0:
        raise ValueError("Expected a finite nonnegative number")
    return result


def normalize(provider, row, tier=False):
    keys = set(row)
    if keys == {"under200k", "over200k"} and provider == "gemini" and not tier:
        return {key: normalize(provider, value, True) for key, value in row.items()}
    if keys == {"inputPerMinute"} and provider == "openai":
        return {"inputPerMinute": float(number(row["inputPerMinute"]))}
    required = {"inputPerM", "outputPerM"}
    if keys != required and not (provider == "gemini" and not tier and keys == required | {"audioPerM"}):
        raise ValueError(f"Unsupported rate fields for {provider}: {sorted(keys)}")
    return {key[:-1] + "K": float(number(value) / 1000) for key, value in row.items()}


def catalog(data):
    if set(data) != {"_meta", "openai", "gemini"} or data["_meta"]["currency"] != "USD":
        raise ValueError("Expected _meta with USD currency, openai and gemini")
    result = {"_meta": data["_meta"]}
    for provider in ("openai", "gemini"):
        result[provider] = {model: normalize(provider, row) for model, row in data[provider].items()}
    return result


def estimate(data, args):
    row = data[args.provider][args.model]
    if data.get("_meta", {}).get("currency", "USD") != "USD":
        raise ValueError("Expected USD catalog")
    if "inputPerMinute" in row:
        if args.seconds is None or args.input is not None or args.output is not None or args.audio:
            raise ValueError("Minute-based pricing requires --seconds only")
        parts = {"durationUsd": number(args.seconds) * number(row["inputPerMinute"]) / 60}
    else:
        if args.input is None or args.output is None or args.seconds is not None:
            raise ValueError("Token pricing requires --input and --output")
        if args.audio and args.provider != "gemini":
            raise ValueError("--audio selects the Gemini STT rate")
        tokens_in, tokens_out = number(args.input), number(args.output)
        input_key = "audioPerK" if args.audio else "inputPerK"
        if "under200k" in row:
            row = row["over200k" if tokens_in > 200000 else "under200k"]
            input_key = "inputPerK"
        parts = {"inputUsd": tokens_in * number(row[input_key]) / 1000,
                 "outputUsd": tokens_out * number(row["outputPerK"]) / 1000}
    parts["totalUsd"] = sum(parts.values())
    return {"provider": args.provider, "model": args.model, **{k: format(v, "f") for k, v in parts.items()}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("catalog").add_argument("file", type=Path)
    usage = commands.add_parser("estimate")
    usage.add_argument("file", type=Path)
    usage.add_argument("provider", choices=["openai", "gemini"])
    usage.add_argument("model")
    usage.add_argument("--input", type=int)
    usage.add_argument("--output", type=int)
    usage.add_argument("--seconds")
    usage.add_argument("--audio", action="store_true")
    args = parser.parse_args()
    try:
        data = json.loads(args.file.read_text(encoding="utf-8"), parse_float=Decimal)
        result = catalog(data) if args.command == "catalog" else estimate(data, args)
        print(json.dumps(result, indent=2, allow_nan=False, ensure_ascii=False))
    except (OSError, KeyError, TypeError, ValueError, InvalidOperation) as error:
        parser.exit(2, f"Pricing error: {error}\n")


if __name__ == "__main__":
    main()
