// Sends login codes through Brevo's HTTPS API. Render's free plan blocks the
// ports that SMTP uses, so Gmail over SMTP can't work there.
const BREVO_URL = "https://api.brevo.com/v3/smtp/email";
const TIMEOUT_MS = 10_000;

// Resolves once Brevo has accepted the email. Throws if it refuses, can't be
// reached, or takes longer than 10 seconds. Errors never include the code.
export async function sendOtpEmail(to, otp) {
  const { BREVO_API_KEY, EMAIL_FROM } = process.env;
  if (!BREVO_API_KEY || !EMAIL_FROM) {
    throw new Error("BREVO_API_KEY and EMAIL_FROM must be set to send email");
  }

  const res = await fetch(BREVO_URL, {
    method: "POST",
    headers: { "api-key": BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { name: "Dr.32 Teeth", email: EMAIL_FROM },
      to: [{ email: to }],
      subject: "Your Login OTP",
      htmlContent: `<p>Your OTP is <strong>${otp}</strong>. It will expire in 5 minutes.</p>`,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS), // covers the reply's body too
  });

  const reply = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Brevo refused the email: ${res.status} ${reply.code ?? ""}`);
}
