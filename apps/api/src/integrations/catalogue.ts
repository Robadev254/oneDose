export const integrationCatalogue = [
  { id: "fhir", title: "DHA Health Information Exchange", contract: "FHIR R4", enabled: false },
  { id: "sha", title: "SHA eligibility and e-Claims", contract: "Coverage and Claim", enabled: false },
  { id: "mpesa", title: "M-Pesa payments", contract: "Safaricom Daraja", enabled: false },
  { id: "notifications", title: "SMS and email", contract: "Delivery provider", enabled: false },
] as const;
