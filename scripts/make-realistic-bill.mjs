// Generates public/samples/realistic-el-paso.pdf: a fictional bill with decoy numbers
// (usage history, prior-year usage, remit-to address) to test extraction.
import PDFDocument from "pdfkit";
import fs from "node:fs";
const n=(v,d=0)=>v.toLocaleString("en-US",{minimumFractionDigits:d,maximumFractionDigits:d});
const $=v=>"$"+n(v,2);
const prev=61204,curr=63690,usage=curr-prev; // 2,486 kWh
const t1=600,r1=0.1124,r2=0.1312,fuelR=0.0287,cust=12.50;
const e1=+(t1*r1).toFixed(2),e2=+((usage-t1)*r2).toFixed(2),fuel=+(usage*fuelR).toFixed(2);
const sub=+(cust+e1+e2+fuel).toFixed(2),fran=+(sub*0.03).toFixed(2),tax=+((sub+fran)*0.0825).toFixed(2);
const total=+(sub+fran+tax).toFixed(2), prevBal=318.42, paid=318.42;
const hist=[["Oct",1980],["Nov",1710],["Dec",1650],["Jan",1720],["Feb",1590],["Mar",1680],["Apr",1840],["May",2210],["Jun",2790],["Jul",3120],["Aug",3010],["Sep",2860],["Oct",usage]];
const BLUE="#1f3a5f",GRAY="#6b6b6b",LINE="#d0d0d0";
const doc=new PDFDocument({size:"LETTER",margin:40});
doc.pipe(fs.createWriteStream("public/samples/realistic-el-paso.pdf"));
const W=612-80;
// header
doc.rect(40,40,W,54).fill(BLUE);
doc.fillColor("#fff").font("Helvetica-Bold").fontSize(20).text("Franklin Ridge Power & Light",56,52);
doc.font("Helvetica").fontSize(9).text("Customer Service 1-800-555-0142  ·  franklinridgepower.example",56,76);
doc.fillColor("#b00020").font("Helvetica-Bold").fontSize(8).text("SAMPLE BILL — FICTIONAL UTILITY AND CUSTOMER, FOR TESTING ONLY",320,100,{width:252,align:"right"});
// account box
doc.fillColor("#000").font("Helvetica-Bold").fontSize(10).text("Account Summary",40,120);
const row=(y,l,v,b)=>{doc.font(b?"Helvetica-Bold":"Helvetica").fontSize(9).fillColor("#000").text(l,40,y).text(v,200,y,{width:90,align:"right"})};
row(136,"Account number","4471-0093-2218");row(149,"Statement date","Oct 21, 2026");row(162,"Due date","Nov 10, 2026");
row(178,"Previous balance",$(prevBal));row(191,"Payment received Oct 8 - thank you","-"+$(paid));row(204,"Current charges",$(total));
doc.moveTo(40,219).lineTo(290,219).strokeColor(LINE).stroke();row(224,"Total amount due",$(total),true);
// service address box
doc.font("Helvetica-Bold").fontSize(10).text("Service Address",320,120);
doc.font("Helvetica").fontSize(9).text("Copper Canyon Coffee Roasters",320,136).text("4410 N Mesa St, Suite B",320,149).text("El Paso, TX 79902",320,162);
doc.font("Helvetica-Bold").fontSize(10).text("Rate Schedule",320,182);
doc.font("Helvetica").fontSize(9).text("Small General Service (SGS-1)",320,198).text("Billing period: Sep 19, 2026 to Oct 18, 2026 (30 days)",320,211);
// usage history chart
doc.font("Helvetica-Bold").fontSize(10).text("13-Month Usage History (kWh)",40,252);
const cx=40,cy=270,ch=90,bw=W/13;const max=3200;
hist.forEach(([m,v],i)=>{const h=v/max*ch;doc.rect(cx+i*bw+6,cy+ch-h,bw-12,h).fill(i===12?BLUE:"#a9b7c8");doc.fillColor(GRAY).font("Helvetica").fontSize(7).text(m,cx+i*bw,cy+ch+4,{width:bw,align:"center"})});
doc.fillColor("#000").font("Helvetica").fontSize(8).text(`Average daily use: ${n(usage/30,1)} kWh   Same month last year: 1,980 kWh   12-month total: ${n(hist.slice(1).reduce((a,b)=>a+b[1],0))} kWh`,40,cy+ch+18);
// meter table
let y=410;doc.font("Helvetica-Bold").fontSize(10).text("Meter Readings",40,y);y+=16;
const cols=[40,130,220,310,400,480];const hdr=["Meter","Read date","Previous","Current","Multiplier","kWh used"];
doc.fontSize(8).fillColor(GRAY);hdr.forEach((h,i)=>doc.text(h,cols[i],y,{width:80,align:i>1?"right":"left"}));y+=12;
doc.moveTo(40,y).lineTo(572,y).strokeColor(LINE).stroke();y+=5;
doc.fillColor("#000").font("Helvetica").fontSize(9);["E-208815","Oct 18, 2026",n(prev),n(curr),"1",n(usage)].forEach((v,i)=>doc.text(v,cols[i],y,{width:80,align:i>1?"right":"left"}));y+=24;
// charges
doc.font("Helvetica-Bold").fontSize(10).text("Current Charges Detail",40,y);y+=16;
const ch2=(l,v,b)=>{doc.font(b?"Helvetica-Bold":"Helvetica").fontSize(9).fillColor("#000").text(l,40,y).text(v,452,y,{width:120,align:"right"});y+=13};
ch2("Customer charge",$(cust));
ch2(`Energy charge, first ${t1} kWh @ $${r1}`,$(e1));
ch2(`Energy charge, next ${n(usage-t1)} kWh @ $${r2}`,$(e2));
ch2(`Fuel adjustment, ${n(usage)} kWh @ $${fuelR}`,$(fuel));
ch2("Subtotal electric service",$(sub));
ch2("Municipal franchise fee (3%)",$(fran));
ch2("State and local sales tax (8.25%)",$(tax));
doc.moveTo(40,y+1).lineTo(572,y+1).strokeColor(LINE).stroke();y+=6;
ch2("Total current charges",$(total),true);
// messages
y+=8;doc.font("Helvetica-Bold").fontSize(9).text("Messages",40,y);y+=12;
doc.font("Helvetica").fontSize(8).fillColor(GRAY).text("Summer peak rates ended Sep 30. Enroll in paperless billing at franklinridgepower.example. Outage? Call 1-800-555-0199.",40,y,{width:W});
// stub
const sy=690;doc.moveTo(40,sy).lineTo(572,sy).dash(3,{space:3}).strokeColor(GRAY).stroke().undash();
doc.fillColor(GRAY).fontSize(7).text("Please detach and return this portion with your payment",40,sy+4);
doc.fillColor("#000").font("Helvetica").fontSize(9).text("Account number 4471-0093-2218",40,sy+20).text(`Amount due ${$(total)} by Nov 10, 2026`,40,sy+33);
doc.text("Remit to: Franklin Ridge Power & Light",320,sy+20).text("PO Box 98105, Phoenix, AZ 85038-0105",320,sy+33);
doc.end();
console.log({usage,e1,e2,fuel,sub,fran,tax,total});
