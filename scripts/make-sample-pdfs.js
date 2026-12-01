// Generates the fictional sample bills as real PDFs (in samples/), so they can be run
// through the same pipeline as uploads. Utilities and customers are made up.
import PDFDocument from "pdfkit";
import fs from "node:fs";

const SAMPLES = [
  { file: "office-california", utility: "Bay Coast Power", kind: "Electric", customer: "Harbor Street Design Studio", addr: "214 Harbor St, Oakland, CA 94607", period: "Sep 1, 2026 – Sep 30, 2026", meter: "E-55120", prev: 48215, curr: 53035, unit: "kWh", price: 0.3 },
  { file: "warehouse-el-paso", utility: "Rio Grande Electric Cooperative", kind: "Electric", customer: "Mesa Vista Logistics", addr: "9800 Gateway Blvd E, El Paso, TX 79927", period: "Aug 15, 2026 – Sep 14, 2026", meter: "E-30871", prev: 402118, curr: 420758, unit: "kWh", price: 0.12 },
  { file: "gas-el-paso", utility: "Franklin Mountain Gas", kind: "Gas", customer: "Sunland Tortilla Bakery", addr: "5120 Doniphan Dr, El Paso, TX 79932", period: "Sep 3, 2026 – Oct 2, 2026", meter: "G-11904", prev: 7731, curr: 9015, unit: "therms", price: 0.8 },
  { file: "print-shop-austin", utility: "Hill Country Light & Power", kind: "Electric", customer: "Riverside Print Shop", addr: "1700 E Oltorf St, Austin, TX 78741", period: "Sep 5, 2026 – Oct 4, 2026", meter: "E-77302", prev: 115402, curr: 124717, unit: "kWh", price: 0.11 },
];
const n = (v, d = 0) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

fs.mkdirSync("public/samples", { recursive: true });
for (const s of SAMPLES) {
  const usage = s.curr - s.prev;
  const charge = usage * s.price;
  const doc = new PDFDocument({ size: "LETTER", margin: 54 });
  doc.pipe(fs.createWriteStream(`public/samples/${s.file}.pdf`));
  doc.font("Helvetica-Bold").fontSize(18).text(s.utility);
  doc.font("Helvetica").fontSize(8).fillColor("#666").text("SAMPLE BILL — FICTIONAL UTILITY AND CUSTOMER, FOR DEMONSTRATION ONLY");
  doc.moveDown().fillColor("#000").fontSize(10);
  doc.text("Account number: 0000-0000-SAMPLE");
  doc.text("Statement date: Oct 6, 2026");
  doc.text("Remit to: PO Box 1000, Sample City, ST 00000");
  doc.moveDown();
  doc.font("Helvetica-Bold").text(`${s.kind} service for`);
  doc.font("Helvetica").text(s.customer).text(s.addr);
  doc.moveDown();
  doc.text(`Billing period: ${s.period}`);
  doc.moveDown();
  doc.text(`Meter ${s.meter}   Previous read: ${n(s.prev)}   Current read: ${n(s.curr)}`);
  doc.font("Helvetica-Bold").text(`Total usage: ${n(usage)} ${s.unit}`);
  doc.font("Helvetica").text(`${s.kind === "Gas" ? "Gas supply" : "Energy charge"}: ${n(usage)} ${s.unit} x $${s.price.toFixed(2)} = $${n(charge, 2)}`);
  doc.text("Taxes and fees: Included");
  doc.moveDown();
  doc.font("Helvetica-Bold").fontSize(12).text(`Amount due: $${n(charge, 2)}`);
  doc.end();
  console.log(`public/samples/${s.file}.pdf  (${n(usage)} ${s.unit})`);
}
