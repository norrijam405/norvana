import {
  assessContentOpportunity,
  type OpportunityInput
} from "./acre-era-content-opportunity.ts";

export type ContentStudioInput = {
  opportunity: OpportunityInput;
  productName: string;
  problem: { en: string; es: string };
  demonstration: { en: string; es: string };
  evidenceRefs: string[];
  campaignMode: "ORGANIC" | "AFFILIATE_CANDIDATE";
};

function clean(value: string, max = 200): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.trim().length > max ||
    /[\x00-\x1f\x7f]/.test(value)
  ) {
    throw new Error("INVALID_CONTENT_INPUT");
  }

  return value.trim();
}

export function createContentCampaign(
  input: ContentStudioInput,
  now: Date = new Date()
) {
  const assessment = assessContentOpportunity(
    input.opportunity,
    now
  );

  if (assessment.recommendation !== "DRAFT_CONTENT") {
    throw new Error(
      `OPPORTUNITY_NOT_READY:${assessment.recommendation}`
    );
  }

  const product = clean(input.productName);
  const problemEn = clean(input.problem.en);
  const problemEs = clean(input.problem.es);
  const demoEn = clean(input.demonstration.en);
  const demoEs = clean(input.demonstration.es);

  if (
    input.campaignMode !== "ORGANIC" &&
    input.campaignMode !== "AFFILIATE_CANDIDATE"
  ) {
    throw new Error("INVALID_CAMPAIGN_MODE");
  }

  if (
    !Array.isArray(input.evidenceRefs) ||
    input.evidenceRefs.length === 0 ||
    input.evidenceRefs.length > 50
  ) {
    throw new Error("CONTENT_EVIDENCE_REQUIRED");
  }

  const evidenceRefs = [
    ...new Set([
      ...assessment.evidenceRefs,
      ...input.evidenceRefs.map(ref => clean(ref, 1500))
    ])
  ];

  const affiliateCandidate =
    input.campaignMode === "AFFILIATE_CANDIDATE";

  return {
    schemaVersion: "ACRE_ERA_CONTENT_STUDIO_R1",
    canonicalProductKey: assessment.canonicalProductKey,
    productName: product,
    createdAt: now.toISOString(),
    opportunityScore: assessment.opportunityScore,
    campaignMode: input.campaignMode,
    durationSeconds: 20,
    productionStyle: "FACELESS_ORIGINAL_DEMONSTRATION",
    evidenceRefs,

    variants: {
      en: {
        language: "en",
        hooks: [
          `Dealing with this? ${problemEn}`,
          `Let's take a closer look at ${product}.`,
          `Would this be useful in your daily routine?`
        ],
        voiceover: [
          `Here's the problem: ${problemEn}`,
          `Let's try ${product}.`,
          demoEn,
          "Would you use something like this?"
        ],
        caption:
          `A closer look at ${product}. Would you use it?`,
        hashtags: [
          "#AcreEra",
          "#ProductDemo",
          "#EverydayFinds"
        ],
        disclosureIfAffiliate:
          affiliateCandidate
            ? "I may earn a commission if you purchase through my affiliate link."
            : null
      },

      es: {
        language: "es",
        hooks: [
          `Te pasa esto? ${problemEs}`,
          `Veamos de cerca este producto: ${product}.`,
          "Te serviria algo asi en tu rutina diaria?"
        ],
        voiceover: [
          `Este es el problema: ${problemEs}`,
          `Vamos a probar ${product}.`,
          demoEs,
          "Usarias algo como esto?"
        ],
        caption:
          `Conoce ${product}. Lo usarias?`,
        hashtags: [
          "#AcreEra",
          "#Demostracion",
          "#ProductosUtiles"
        ],
        disclosureIfAffiliate:
          affiliateCandidate
            ? "Puedo recibir una comision si compras mediante mi enlace de afiliado."
            : null
      }
    },

    shotList: [
      {
        startSecond: 0,
        endSecond: 3,
        purpose: "HOOK",
        instruction: "Show the actual problem."
      },
      {
        startSecond: 3,
        endSecond: 12,
        purpose: "DEMONSTRATION",
        instruction: "Film the exact product in actual use."
      },
      {
        startSecond: 12,
        endSecond: 17,
        purpose: "RESULT",
        instruction: "Show only the result actually observed."
      },
      {
        startSecond: 17,
        endSecond: 20,
        purpose: "CTA",
        instruction: "Invite feedback without unsupported claims."
      }
    ],

    reviewRequirements: [
      "CONFIRM_PRODUCT_IDENTITY",
      "CONFIRM_FOOTAGE_OWNERSHIP",
      "VERIFY_ALL_PRODUCT_CLAIMS",
      "REVIEW_BOTH_LANGUAGES",
      "CONFIRM_SCRIPT_FITS_DURATION",
      "FOUNDER_APPROVAL_REQUIRED",
      ...(affiliateCandidate
        ? [
            "VERIFY_AFFILIATE_ELIGIBILITY",
            "VERIFY_LINK_AUTHORIZATION",
            "INCLUDE_CLEAR_AFFILIATE_DISCLOSURE"
          ]
        : [])
    ],

    evidenceState: "OPERATOR_REPORTED_NOT_INDEPENDENTLY_VERIFIED",
    approvalState: "DRAFT_ONLY",
    publishingAuthorized: false,
    commercialAuthorization: false,
    spendingAuthorized: false,
    additionalCostCents: 0
  } as const;
}
