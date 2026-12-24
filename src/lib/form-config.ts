// Only the public Turnstile key goes in the page. The Worker holds the secret.
const DEFAULT_WORKERFLOW_API_BASE = "https://apicloudflarewndml.dentistrybrandsllc.com";
const DEFAULT_TURNSTILE_SITE_KEY = "0x4AAAAAABRmRR5dqJGZRe6K";

/** The handler accepts exactly this form id and this Turnstile action. */
export const CONTACT_FORM_ID = "classics_contact";

export function getFormConfig() {
  const endpoint = import.meta.env.PUBLIC_CLASSICS_FORMS_ENDPOINT?.trim();
  const base = import.meta.env.PUBLIC_WORKERFLOW_API_BASE?.trim().replace(/\/+$/, "") || DEFAULT_WORKERFLOW_API_BASE;
  return {
    formId: CONTACT_FORM_ID,
    turnstileAction: CONTACT_FORM_ID,
    turnstileSiteKey: import.meta.env.PUBLIC_TURNSTILE_SITE_KEY?.trim() || DEFAULT_TURNSTILE_SITE_KEY,
    submissionEndpoint: endpoint || `${base}/api/classics_forms`,
  };
}
