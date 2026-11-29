"""Environment variable readers shared across the configuration modules"""

import os


def require(key: str) -> str:
    """Return the value of an environment variable or raise if missing

    Args:
        key: The environment variable name

    Returns:
        The environment variable value

    Raises:
        RuntimeError: If the environment variable is not set
    """
    value = os.getenv(key)
    if not value:
        raise RuntimeError(f"Missing required environment variable: {key}")
    return value


def optional_csv_env(key: str) -> list[str]:
    """Return a comma-separated environment variable as a list."""
    return [value.strip() for value in os.getenv(key, "").split(",") if value.strip()]


def optional_bool_env(key: str, default: bool) -> bool:
    """Return an optional boolean environment variable value

    Args:
        key: The environment variable name
        default: The fallback value when the variable is not set or blank

    Returns:
        The parsed boolean value

    Raises:
        RuntimeError: If the environment variable is not a supported boolean value
    """
    value = os.getenv(key)
    if value is None or not value.strip():
        return default

    normalized_value = value.strip().lower()
    if normalized_value == "true":
        return True
    if normalized_value == "false":
        return False

    raise RuntimeError(f"Invalid {key}={value!r}. Must be true or false")


def read_count_setting(key: str, default: int, *, minimum: int = 1, maximum: int | None = None) -> int:
    """Return a setting that counts something, such as months, requests or jobs

    Args:
        key: Environment variable holding the count
        default: The count when the variable is unset or blank
        minimum: The least the count may be
        maximum: The most the count may be, or None for no limit

    Raises:
        RuntimeError: The value is not a whole number from the minimum up to the maximum
    """
    value = os.getenv(key, "").strip()
    if not value:
        return default
    if not value.isdecimal() or int(value) < minimum or (maximum is not None and int(value) > maximum):
        limits = f"at least {minimum}" if maximum is None else f"from {minimum} to {maximum}"
        raise RuntimeError(f"Invalid {key} {value!r}. It must be a whole number {limits}")
    return int(value)


def unique_values(values: list[str]) -> list[str]:
    """Return values with duplicates removed while preserving order."""
    return list(dict.fromkeys(values))
