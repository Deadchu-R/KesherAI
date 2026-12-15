/** The setup instructions that apply to the detected Android build. */
export type AndroidInputGuide = "samsung" | "hyperos" | "coloros" | "generic";

/** Identifies the setup guide from the properties reported by Android. */
export function androidInputOem(props: Record<string, string>): { manufacturer: string; guide: AndroidInputGuide } {
  const manufacturer = props["ro.product.manufacturer"] || props["ro.product.brand"] || "";
  const brands = [manufacturer, props["ro.product.brand"]].map((value) => value?.trim().toLowerCase());
  if (brands.includes("samsung")) return { manufacturer, guide: "samsung" };
  if (props["ro.mi.os.version.name"] || props["ro.miui.ui.version.name"] ||
      brands.some((brand) => brand === "xiaomi" || brand === "redmi" || brand === "poco")) {
    return { manufacturer, guide: "hyperos" };
  }
  if (props["ro.build.version.opporom"] || props["ro.build.version.oplusrom"] ||
      brands.some((brand) => brand === "oppo" || brand === "realme" || brand === "oneplus")) {
    return { manufacturer, guide: "coloros" };
  }
  return { manufacturer, guide: "generic" };
}

/** Classifies the probe, including Android builds that print an exception and exit successfully. */
export function androidInputStatus({ code, out }: { code: number; out: string }): "inject-events" | "failed" | "no-error" {
  if (/\bINJECT_EVENTS\b/i.test(out)) return "inject-events";
  return code !== 0 || out.trim() ? "failed" : "no-error";
}
