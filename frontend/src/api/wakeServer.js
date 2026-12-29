// Render's free server sleeps after 15 quiet minutes and needs about a minute to
// wake up. Netlify's proxy gives up after 26 seconds, so a request sent to a
// sleeping server fails, and repeating it could book or send something twice.
// So: check first with a harmless request, repeat that until the server answers,
// and only then send the real request, once.
const MINUTE = 60_000;

export function createWaker({
  check, // resolves to true once the server answers
  onState, // called with "waking", "awake" or "failed"
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  awakeForMs = 10 * MINUTE,
  giveUpAfterMs = 3 * MINUTE,
  noticeAfterMs = 2_000,
  pauseMs = 2_000,
}) {
  let lastAnswer = -Infinity;
  let waking = null;

  const answered = () => {
    lastAnswer = now();
  };

  async function wake() {
    const start = now();
    const notice = setTimeout(() => onState("waking"), noticeAfterMs);
    try {
      while (!(await check().catch(() => false))) {
        if (now() - start >= giveUpAfterMs) {
          onState("failed");
          throw new Error("The server isn't responding");
        }
        onState("waking");
        await sleep(pauseMs);
      }
      answered();
      onState("awake");
    } finally {
      clearTimeout(notice);
    }
  }

  return {
    answered,
    // The server went away: check again before the next request
    lost: () => {
      lastAnswer = -Infinity;
    },
    // Resolves when the server is awake. Requests that wait together share one check.
    ready: () => {
      if (now() - lastAnswer < awakeForMs) return Promise.resolve();
      waking ??= wake().finally(() => {
        waking = null;
      });
      return waking;
    },
  };
}
