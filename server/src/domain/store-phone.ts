export function maskStorePhone(value: string | null) {
  if (!value) return null;
  return value.split(/[;；/、,，]+/).map((part) => {
    const digits = part.replace(/\D/g, "");
    return digits.length >= 4 ? `****${digits.slice(-4)}` : "****";
  }).join(" / ");
}

/** 月度比对保留原值用于落库及确认，只在响应里打码。 */
export function maskPhoneFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskPhoneFields);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key, /^(tel|phone|电话)$/i.test(key)
      ? Array.isArray(item) ? item.map((v) => maskStorePhone(typeof v === "string" ? v : null)) : maskStorePhone(typeof item === "string" ? item : null)
      : maskPhoneFields(item),
  ]));
}
