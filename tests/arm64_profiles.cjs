// Test input for the isolated OpenWrt guest. Use the same policy builder as the UI.
const fs = require("node:fs");
const vm = require("node:vm");
const P = vm.runInNewContext(
  ["api", "policies"]
    .map((n) => fs.readFileSync(__dirname + "/../web/" + n + ".js", "utf8"))
    .join("\n") + "\nPolicies",
  { NetworkPlan: require("../web/planner-core"), TextEncoder },
);
const net = {
  lan: "192.168.1.0/24",
  router: "192.168.1.1",
  external: ["eth1", "wwan0"],
  externalNames: ["wan", "wwan"],
  tunnels: ["wg-home", "wgwork"],
  guestBridges: ["br-mguest"],
  offload: false,
};
const macs = "02:00:00:00:00:31",
  ips = "192.168.1.55";
const cases = [
  { kind: "dns", label: "office", target: ips },
  { kind: "family", macs, resolver: "9.9.9.9" },
  { kind: "printer", macs, target: "192.168.2.55" },
  { kind: "things", macs: "02:00:00:00:00:32", target: ips },
  { kind: "speed", dev: "eth1", upload: "22000", download: "90000" },
  { kind: "speed", dev: "wwan0", upload: "7000", download: "20000" },
  {
    kind: "guest",
    bridge: "br-mguest",
    download: "85000",
    upload: "42000",
    downloadTotal: "100000",
    uploadTotal: "50000",
    downloadReserve: "13000",
    uploadReserve: "5000",
  },
  { kind: "reserve", cost: true, ips, mobile: "wwan", stability: "120" },
  { kind: "vpn", wg: "wg-home", work: true, fallback: "block", ips },
];
const load = [
  { kind: "speed", dev: "eth1", upload: "512", download: "384" },
  {
    kind: "guest",
    bridge: "br-mguest",
    download: "128",
    upload: "128",
    downloadTotal: "384",
    uploadTotal: "512",
    downloadReserve: "192",
    uploadReserve: "288",
  },
];
const vpn = [{ kind: "vpn", wg: "wgwork", work: true, fallback: "block", ips }];
for (const input of process.argv.includes("--vpn")
  ? vpn
  : process.argv.includes("--load")
    ? load
    : cases) {
  const config = P.demoConfig(
    {
      dns: "dhcp",
      family: "dhcp",
      printer: "firewall",
      things: "firewall",
      speed: "sqm",
      guest: "sqm",
      reserve: "mwan3",
      vpn: "pbr",
    }[input.kind],
  );
  for (const e of P.build(input, config, net)) {
    const key = e.config + "." + e.section;
    if (e.action === "add") console.log("set " + key + "=" + e.type);
    for (const [k, v] of Object.entries(e.values)) {
      for (const val of [v].flat()) {
        if (/['\r\n]/.test(val)) throw Error("Unexpected UCI input");
        console.log(
          (Array.isArray(v) ? "add_list " : "set ") +
            key +
            "." +
            k +
            "='" +
            val +
            "'",
        );
      }
    }
  }
}
