// Loaded into the server under test with "node --import". Sends calls meant for
// Brevo to the fake in otp-email.test.js, and blocks every other address.
const realFetch = globalThis.fetch;

globalThis.fetch = (url, options) => {
  if (String(url) !== "https://api.brevo.com/v3/smtp/email") {
    throw new Error(`Test server tried to call ${url}`);
  }
  return realFetch(process.env.FAKE_EMAIL_URL, options);
};
