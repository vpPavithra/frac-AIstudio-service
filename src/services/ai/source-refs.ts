// SOURCE LINKS (C4, 25 Nov 2026): the sources an activity can cite, numbered for the model, and the way back from a
// number to a link. Research sources are S1…Sn, the team's uploaded job descriptions D1…Dn. The model answers with a
// ref ("S3"); code turns it into a copy of that source's title and link (FracActivity.link), so a later research re-run
// cannot break it. A ref that is not on the list is dropped, never guessed. Pure.
import type { FracDocument } from "../../models/document.model.ts";
import type { Frac, FracActivityLink } from "../../models/frac.model.ts";

export interface SourceRefs {
  /** The numbered list for a prompt; "" when there is nothing to cite. */
  block: string;
  /** The link a ref points to, or undefined for "", an unknown ref, or a malformed one. */
  resolve(ref: string | undefined): FracActivityLink | undefined;
  /** Whether there is anything to cite at all. */
  any: boolean;
  /**
   * The tier a ref gives an activity: its research source's tier (JD, Programme guideline…), "JD" for the team's
   * uploaded job description, or "" for an unknown ref.
   */
  tierOf(ref: string | undefined): string;
}

/** The tiers an activity may carry; a source's tier counts when it starts with one ("Facility standard (IPHS…)"). */
const TIERS = ["JD", "Programme guideline", "Facility standard", "Inferred – verify"];
const knownTier = (tier: string) => TIERS.find((t) => tier.trim().toLowerCase().startsWith(t.toLowerCase())) ?? "";

/** The FRAC's research sources and the team's uploaded job descriptions, numbered S1… and D1…. */
export function sourceRefs(frac: Frac, documents: FracDocument[] = []): SourceRefs {
  const sources = frac.research?.sources ?? [];
  const briefs = documents.filter((d) => d.kind === "brief");
  const lines = [
    ...sources.map((s, i) => `S${i + 1} ${s.title}${[s.issuer, s.year].filter(Boolean).length ? ` (${[s.issuer, s.year].filter(Boolean).join(", ")})` : ""}`),
    ...briefs.map((d, i) => `D${i + 1} ${d.filename} (the team's uploaded document)`),
  ];
  return {
    any: lines.length > 0,
    block: lines.length ? `SOURCES (cite the one each activity comes from by its ref):\n${lines.join("\n")}` : "",
    resolve(ref) {
      const m = /^\s*([SD])(\d+)\s*$/i.exec(ref ?? "");
      if (!m) return undefined;
      const n = Number(m[2]) - 1;
      if (m[1].toUpperCase() === "S") {
        const s = sources.at(n);
        return s && n >= 0 ? { kind: "source", title: s.title, ...(s.url ? { url: s.url } : {}) } : undefined;
      }
      const d = briefs.at(n);
      return d && n >= 0 ? { kind: "document", title: d.filename } : undefined;
    },
    tierOf(ref) {
      const link = this.resolve(ref);
      if (!link) return "";
      // The document slot is the team's job description (or a government order setting the duties)
      if (link.kind === "document") return "JD";
      const n = Number(/\d+/.exec(ref ?? "")?.[0]) - 1;
      return knownTier(sources.at(n)?.tier ?? "");
    },
  };
}
