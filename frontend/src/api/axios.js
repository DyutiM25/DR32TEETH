import axios from "axios";
import { createWaker } from "./wakeServer.js";

// In production the API is at /api on the same address as the website
// (see netlify.toml), so the login cookie is never a third-party cookie.
const baseURL =
  import.meta.env.VITE_API_BASE_URL ||
  (import.meta.env.MODE === "development"
    ? "http://localhost:3000/api"
    : "/api");

const axiosInstance = axios.create({
  baseURL,
  withCredentials: true,
});

// "awake", "waking" or "failed", for the message in ServerNotice.jsx
let serverState = "awake";
const listeners = new Set();
export const getServerState = () => serverState;
export const subscribeToServerState = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const waker = createWaker({
  // A sleeping server can answer with a web page, so look at the content too
  check: async () => {
    const res = await axios.get(`${baseURL}/health`, { timeout: 30_000 });
    return res.data?.status === "ok";
  },
  onState: (state) => {
    serverState = state;
    listeners.forEach((listener) => listener());
  },
});

axiosInstance.interceptors.request.use(async (config) => {
  await waker.ready();
  return config;
});

axiosInstance.interceptors.response.use(
  (response) => {
    waker.answered();
    return response;
  },
  (error) => {
    // No answer, or the proxy couldn't reach the server
    if (!error.response || [502, 504].includes(error.response.status)) waker.lost();
    else waker.answered();
    return Promise.reject(error);
  },
);

export default axiosInstance;
