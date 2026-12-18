export const API_KEY_NAME_MAX_LENGTH = 100;
export const API_KEY_NOTE_MAX_LENGTH = 500;

export const KEY_LIMIT_TYPES = [
  { value: "usd", label: "USD ($)" },
  { value: "tokens", label: "Tokens" },
];
export const KEY_LIMIT_RESETS = [
  { value: "never", label: "Never", per: "in total" },
  { value: "daily", label: "Daily", per: "per day" },
  { value: "weekly", label: "Weekly", per: "per week" },
  { value: "monthly", label: "Monthly", per: "per month" },
];
export const KEY_LIMIT_DEFAULT_RESET = "monthly";
export const KEY_LIMIT_WARN_RATIO = 0.8;
export const KEY_LIMIT_MAX = { usd: 1_000_000, tokens: 1_000_000_000_000 };
export const KEY_EXPIRY_PRESETS = [
  { value: "never", label: "Never", days: null },
  { value: "7d", label: "7 days", days: 7 },
  { value: "30d", label: "30 days", days: 30 },
  { value: "90d", label: "90 days", days: 90 },
  { value: "custom", label: "Custom date", days: null },
];
