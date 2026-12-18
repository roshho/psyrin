import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const bundle = await readFile(new URL("../dist/smartcare.js", import.meta.url), "utf8");
const revision = JSON.stringify(createHash("sha256").update(bundle).digest("hex"));
const launch = `void (() => {
  if (window !== window.top || location.origin !== "https://dtappleseedsc.smartcarenet.com" ||
      location.pathname !== "/AppleseedSmartcareTrain/BasePages/Application.aspx") {
    alert("Sign in to the Appleseed SmartCare training portal and open the intended chart first.");
    return;
  }
  if (window.psyrinAssignmentBookmark === ${revision} && typeof window.smartCareOpenPanel === "function") {
    window.smartCareOpenPanel();
    return;
  }
  const previous = document.querySelector("#psyrin-smartcare-panel")?.shadowRoot;
  if (previous?.querySelector("dialog")?.open) return;
  previous?.querySelector("#close-panel")?.click();
${bundle}
  window.psyrinAssignmentBookmark = ${revision};
})()`;
const bookmark = `javascript:${encodeURIComponent(launch)}`;

await writeFile(new URL("../dist/open-smartcare-panel.html", import.meta.url), `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open the SmartCare filing panel</title>
<style>
  body { margin: 4rem auto; max-width: 38rem; padding: 0 1.25rem; color: #142b35; font: 1rem/1.55 system-ui, sans-serif; }
  a.bookmark { display: inline-block; padding: .6rem .9rem; border-radius: .35rem; background: #11586b; color: white; font-weight: 650; }
</style>
<main>
  <h1>Open the SmartCare filing panel</h1>
  <p>Drag this link to your bookmarks bar.</p>
  <p><a class="bookmark" href="${bookmark}">SmartCare filing panel</a></p>
  <p>Sign in to the <a href="https://dtappleseedsc.smartcarenet.com/AppleseedSmartcareTrain/">Appleseed training portal</a>, open the assignment chart, and click the bookmark.</p>
</main>
</html>
`);
