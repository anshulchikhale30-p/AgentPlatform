const [major, minor] = process.versions.node.split(".").map(Number);
if (major !== 24 || minor < 11) throw new Error("Node 24.11+ required");
