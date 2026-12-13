globalThis.probe = async () => {
  const [t] = await chrome.tabs.query({ url: "https://probe.test/*" });
  const [r] = await chrome.scripting.executeScript({
    target: { tabId: t.id },
    func: async () => {
      await new Promise((ok) => setTimeout(ok, 60));
      return { asyncResult: "yes" };
    },
  });
  return { tabId: t.id, raw: JSON.stringify(r), result: r.result };
};
