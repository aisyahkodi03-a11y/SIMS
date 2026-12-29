// Simulates ESP32 devices (proof of concept for RFID, RTLS and WSN).
// Usage: node simulate-device.js <device-key>   (copy the key from the Devices page)
const key = process.argv[2];
const URL_ = process.env.SIMS_URL || 'http://localhost:3000';
if (!key) { console.log('Usage: node simulate-device.js <device-key>'); process.exit(1); }

const readings = [
  { device: 'ESP32-1', kind: 'RFID', sku: 'SKU001', location: 'Receiving door' },
  { device: 'ESP32-2', kind: 'RTLS', sku: 'SKU002', location: 'Rack B2' },
  { device: 'ESP32-3', kind: 'WSN', location: 'Store room', temperature: 28.4, humidity: 71 },
];

(async () => {
  for (const r of readings) {
    const res = await fetch(`${URL_}/api/device/reading`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': key }, body: JSON.stringify(r),
    });
    console.log(r.kind, res.status, await res.text());
  }
})();
