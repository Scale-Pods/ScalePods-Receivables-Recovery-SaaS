const fs = require('fs');
const p = 'src/dashboard/components/InvoiceIntakeBlock.tsx';
let s = fs.readFileSync(p, 'utf8');
const start = s.indexOf('                        {/* Bucket + Risk Score Assessment */}');
const end = s.indexOf('                        {/* Recovery Sequence Selector: Light, Moderate, Extreme, Custom (Finalized) */}');
if (start < 0 || end < 0 || end < start) {
  throw new Error('Could not locate risk assessment block');
}
s = s.slice(0, start) + '                        {renderRiskAssessment()}\n\n' + s.slice(end);
fs.writeFileSync(p, s, 'utf8');
console.log('ok');
