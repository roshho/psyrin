const runReference = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function redactionDetails(data) {
  return JSON.stringify(data, (key, value) => {
    if (key === "runRef" && typeof value === "string" && runReference.test(value)) return undefined;
    if (key === "elapsedMs" && Number.isFinite(value)) return undefined;
    return value;
  });
}

module.exports = { redactionDetails };
