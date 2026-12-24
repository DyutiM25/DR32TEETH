import { useSyncExternalStore } from "react";
import { getServerState, subscribeToServerState } from "../../api/axios.js";

const MESSAGES = {
  waking: "Waking up the server. This can take about a minute.",
  failed: "The server isn't responding. Please try again in a few minutes.",
};

const ServerNotice = () => {
  const message = MESSAGES[useSyncExternalStore(subscribeToServerState, getServerState)];
  if (!message) return null;

  return (
    <div
      id="server-notice"
      role="status"
      className="fixed bottom-4 inset-x-4 mx-auto max-w-md bg-gray-800 text-white text-sm text-center px-4 py-3 rounded-lg shadow-lg z-[60]"
    >
      {message}
    </div>
  );
};

export default ServerNotice;
