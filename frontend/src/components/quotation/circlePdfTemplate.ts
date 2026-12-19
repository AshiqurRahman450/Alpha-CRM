// Clean, centered, uniform-font 5-page Alpha Circle Lift Presentation Template
import { QuotationData, parseDeliveryDays, normalizeCirclePaymentTerms } from '../../types/quotation';

const CIRCLE_FONT = "'Segoe UI', Arial, Helvetica, sans-serif";

function escapeHtml(val?: string | number | null): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const CIRCLE_PDF_PAGES_RAW: string[] = ['', '', '', '', ''];

export function sanitizeCircleParagraphs(html: string, _pageNum: number, _data?: QuotationData): string {
  if (!html) return html;
  let updated = html;
  updated = updated.replace(/<div class="client-signature-box"[\s\S]*?<\/div>/g, '');
  updated = updated.replace(/<div class="circle-client-sign-p5"[\s\S]*?<\/div>/g, '');
  updated = updated.replace(/Flit icon\s+and\s+Ricardo/gi, 'Flit icon');
  return updated;
}

export function renderCirclePdfPage(pageIdx: number, data: QuotationData): string {
  const formatINR = (val: number) => Number(val || 0).toLocaleString('en-IN');

  const clientName = data.clientName?.trim() || 'Mr. Mohan George';
  const projectCity = data.projectCity?.trim() || 'Chennai';
  const modelName = data.model?.trim() || 'Alpha Circle Lift';
  const offerNo = data.offerNo?.trim() || 'AE/QTN13052026-330';
  const offerDate = data.offerDate?.trim() || '13/05/2026';
  const bdmName = data.representativeName?.trim() || 'BDM Signatory';
  const subjectText =
    data.subject?.trim() || 'Supply, Install, test and commission of Alpha Circle Elevator.';

  const bgCover =
    '<img class="im" src="/quotation/circle/img_0.jpg" style="position:absolute;left:-7.2px;top:0;z-index:1;width:734.4px;height:1040px;object-fit:cover;pointer-events:none;" alt="">';
  const bgLetterhead =
    '<img class="im" src="/quotation/circle/img_1.jpg" style="position:absolute;left:-7.2px;top:0;z-index:1;width:734.4px;height:1040px;object-fit:cover;pointer-events:none;" alt="">';

  if (pageIdx === 0) {
    // PAGE 1: Cover — bold dynamic fields in the normal bottom-left corner
    return `<div class="page circle-page" id="p0" style="width:720px;height:1040px;position:relative;overflow:hidden;background:#ffffff;font-family:${CIRCLE_FONT};">
${bgCover}
<div style="position:absolute;left:65.6px;top:862px;width:580px;z-index:10;text-align:left;font-family:${CIRCLE_FONT};color:#000000;">
  <div style="font-size:21px;font-weight:700;line-height:1.5;color:#000000;">Name : ${escapeHtml(clientName)}</div>
  <div style="font-size:21px;font-weight:700;line-height:1.5;color:#000000;">Project City : ${escapeHtml(projectCity)}</div>
  <div style="font-size:21px;font-weight:700;line-height:1.5;color:#000000;">Model : ${escapeHtml(modelName)}</div>
</div>
</div>`;
  }

  if (pageIdx === 1) {
    // PAGE 2: Intent Letter & About the Company — uniform font & consistent format
    return `<div class="page circle-page" id="p1" style="width:720px;height:1040px;position:relative;overflow:hidden;background:#ffffff;font-family:${CIRCLE_FONT};">
${bgLetterhead}
<div style="position:absolute;left:44px;top:134px;width:632px;z-index:10;font-family:${CIRCLE_FONT};font-size:12px;font-weight:400;line-height:1.65;color:#000000;">
  <div style="margin-bottom:4px;font-weight:700;">Quotation No: ${escapeHtml(offerNo)}</div>
  <div style="margin-bottom:18px;">Date: ${escapeHtml(offerDate)}</div>

  <div style="margin-bottom:2px;">To,</div>
  <div style="margin-bottom:12px;">${escapeHtml(clientName)}</div>

  <div style="margin-bottom:20px;">Sub: ${escapeHtml(subjectText)}</div>

  <p style="margin:0 0 18px 0;text-align:justify;">
    Alpha Elevators will supply, install, test, and commission a complete elevator system based on the selected model circle. The scope includes an Italian motor &amp; controller, customized cabin interiors, safety components like ARD, COP/LOP with indicators, and auto/manual doors. Installation adheres to IS &amp; EN standards, followed by rigorous testing, demo, and handover. Fixtures, documentation, and after-sales service with 1-year warranty are included. Designed for safety, reliability, and elegant finishes — Alpha ensures a premium, compliant, and worry-free vertical mobility solution.
  </p>

  <div style="margin:0 0 10px 0;font-size:13px;font-weight:600;color:#000000;">About the Company</div>

  <p style="margin:0 0 14px 0;text-align:justify;">
    Welcome to Alpha Elevators, where vertical mobility meets sophistication! We are a fast-emerging brand in the elevator industry. Powered by Flit icon group of Companies, we blend Indian ingenuity with Italian craftsmanship to redefine excellence in vertical transportation.
  </p>

  <p style="margin:0 0 18px 0;text-align:justify;">
    With a state-of-the-art manufacturing facility in Bangalore and partnerships with Italian companies for motors and controllers, our elevators offer a seamless fusion of precision engineering and artisanal craftsmanship. Backed by over 15 years of expertise, our team ensures effortless installations and reliable servicing. From bustling commercial spaces to serene residences, Alpha Elevators symbolizes luxury, safety, and efficiency.
  </p>

  <p style="margin:0 0 18px 0;">
    Thank you for joining us as we elevate your expectations and ascend new heights together!
  </p>

  <p style="margin:0 0 28px 0;text-decoration:underline;text-underline-offset:3px;text-align:justify;">
    Vision - &ldquo;To elevate everyday living by delivering world-class elevator solutions that blend cutting-edge safety, lasting reliability, and timeless design — making vertical mobility seamless, stylish, and secure for every space we touch.&rdquo;
  </p>

  <p style="margin:0;font-size:13px;line-height:1.55;color:#000000;">
    Note: We are the authorized partners for Flit icon, ensuring genuine components and reliable solutions for every installation.
  </p>
</div>
</div>`;
  }

  if (pageIdx === 2) {
    // PAGE 3: Lift Specification & Dimensions — all fields & values centered, uniform font & weight
    const installationVal = data.shaftType?.trim() || 'Indoor';
    const cabinTypeVal = data.cabinWalls?.trim() || 'Standard Cabin';
    const operatingSystemVal = data.machine?.trim() || 'Hydraulic';
    const operationVal = data.doorAccess?.trim() || 'Automatic(One –Touch) with call reservation';
    const capacityVal = data.ratedLoad?.trim() || 'Upto 180 Kgs (2 passengers)';
    const powerVal = (data.powerSupply?.trim() === 'Third Phase' ? 'Three Phase' : data.powerSupply?.trim()) || 'Single Phase';
    const speedVal = data.speed?.trim() || 'Upto 0.5 m/s';
    const stopsVal = data.noOfStops?.trim() || '2 Stops/G+1';
    const warrantyVal = data.manufacturingWarranty?.trim() || '60 Months';
    const cylinderDiaVal = data.hoistWayShaftSize?.trim() || '1150 mm';
    const headroomVal = data.finalStop?.trim() || data.minFloorHeight?.trim() || '2850 mm';
    const pitDepthVal = data.pitDepth?.trim() || '150 mm/ Ramp';

    const overviewRows: Array<[string, string]> = [
      ['Model', modelName],
      ['Installation', installationVal],
      ['Cabin type', cabinTypeVal],
      ['Operating System', operatingSystemVal],
      ['Operation', operationVal],
      ['Capacity', capacityVal],
      ['Power requirement', powerVal],
      ['Speed', speedVal],
      ['Stops/Floor Numbering', stopsVal],
      ['Product Warranty', warrantyVal],
    ];

    const dimensionRows: Array<[string, string]> = [
      ['External cylinder diameter', cylinderDiaVal],
      ['Minimum Headroom', headroomVal],
      ['Minimum Required Pit depth', pitDepthVal],
    ];

    const labelTd = `width:406px;background:#acb8c6;border:1px solid #000000;padding:5px 10px;text-align:center;vertical-align:middle;font-family:${CIRCLE_FONT};font-size:11px;font-weight:400;color:#000000;line-height:1.3;`;
    const valueTd = `width:266px;background:#ffffff;border:1px solid #000000;padding:5px 10px;text-align:center;vertical-align:middle;font-family:${CIRCLE_FONT};font-size:11px;font-weight:400;color:#000000;line-height:1.3;word-break:break-word;`;
    const bannerTh = `background:#001f5d;border:1px solid #000000;padding:7px 10px;text-align:center;vertical-align:middle;font-family:${CIRCLE_FONT};font-size:14.5px;font-weight:600;color:#ffffff;`;

    const renderRows = (rows: Array<[string, string]>) =>
      rows
        .map(
          ([label, val]) =>
            `<tr><td style="${labelTd}">${escapeHtml(label)}</td><td style="${valueTd}">${escapeHtml(val)}</td></tr>`
        )
        .join('\n');

    const accessories = [
      'ARD – Automatic Rescue Device',
      'Single Phase Protection',
      'Interlocking Switches',
      'Imported Motor and controller',
      'Reverse Phase Protection',
      'Anti-Squeeze Door system',
      'Self-Diagnostic Control System',
      'Alarm',
      'COP & LOP – BCG BUTTONS',
    ];

    return `<div class="page circle-page" id="p2" style="width:720px;height:1040px;position:relative;overflow:hidden;background:#ffffff;font-family:${CIRCLE_FONT};">
${bgLetterhead}
<div style="position:absolute;left:24px;top:116px;width:672px;z-index:10;font-family:${CIRCLE_FONT};color:#000000;">
  <div style="text-align:center;font-size:18px;font-weight:600;letter-spacing:0.3px;margin-bottom:10px;color:#000000;">
    LIFT SPECIFICATION
  </div>

  <table style="width:100%;border-collapse:collapse;table-layout:fixed;border:1px solid #000000;">
    <tbody>
      <tr>
        <th colspan="2" style="${bannerTh}">Lift Overview</th>
      </tr>
      ${renderRows(overviewRows)}
      <tr>
        <th colspan="2" style="${bannerTh}">Dimensions</th>
      </tr>
      ${renderRows(dimensionRows)}
    </tbody>
  </table>

  <div style="margin-top:16px;padding:0 16px;">
    <div style="font-size:13px;font-weight:600;color:#000000;margin-bottom:8px;">
      Accessories and features
    </div>
    <ul style="margin:0;padding-left:20px;list-style-type:disc;font-size:11.5px;font-weight:400;line-height:1.58;color:#000000;">
      ${accessories.map((item) => `<li>${escapeHtml(item)}</li>`).join('\n      ')}
    </ul>
  </div>
</div>

<div style="position:absolute;left:32px;top:892px;width:656px;z-index:10;display:flex;justify-content:space-between;align-items:flex-start;font-family:${CIRCLE_FONT};color:#000000;">
  <div style="width:280px;text-align:center;">
    <div style="font-size:12.5px;font-weight:400;color:#000000;margin-bottom:16px;">BDM Signature</div>
    <div style="font-size:12.5px;font-weight:400;color:#000000;">${escapeHtml(bdmName)}</div>
  </div>
  <div style="width:280px;text-align:center;">
    <div style="font-size:12.5px;font-weight:400;color:#000000;margin-bottom:16px;">Customer Signature</div>
    <div style="font-size:12.5px;font-weight:400;color:#000000;">${escapeHtml(clientName)}</div>
  </div>
</div>
</div>`;
  }

  if (pageIdx === 3) {
    // PAGE 4: Technical/Cabin Specifications, Pricing & Commercial Terms — all fields & values centered, uniform font
    const clearOpeningVal = data.clearOpening?.trim() || '600 mm';
    const cabinHeightVal = data.minFloorHeight?.trim() || '2010 mm';
    const cabinDiaColVal = data.carSize?.trim() || '750 mm';
    const lightingVal = data.ceiling?.trim() || 'Automatic LED lighting and cabin fan';
    const doorOpeningVal =
      data.doorOpening?.trim() || 'Same side (in-line) and walk through (180°), 90° right or left';
    const doorHingesVal =
      data.doorSpecifications?.trim() || 'Hinged on top left, door swings to the left (from inside the cabin)';
    const controlsVal = data.copAndLop?.trim() || 'Push button call with precise leveling at each landing';
    const powerFailureVal = data.battery?.trim() || 'Automatic descent to ground level at safety speed';
    const safetyWarrantyVal = data.manufacturingWarranty?.trim()
      ? `${data.manufacturingWarranty.trim()} warranty from installation`
      : '60-month limited warranty from installation';

    const cabinSpecRows: Array<[string, string]> = [
      ['Entrance Width Opening', clearOpeningVal],
      ['Internal Cabin Height', cabinHeightVal],
      ['Internal Cabin Diameter (Between Columns)', cabinDiaColVal],
      ['Internal Cabin Diameter (Without Columns)', '820 mm'],
      ['Lighting & Ventilation', lightingVal],
      ['Door Openings', doorOpeningVal],
      ['Door Hinges', doorHingesVal],
      ['Door Closer Height', '2025 mm'],
      ['Doors Per Landing', 'Two door only'],
      ['Electrical Circuits', '24 Volt with all controls in cabin'],
      ['Controls', controlsVal],
    ];

    const safetySpecRows: Array<[string, string]> = [
      ['Power Failure Response', powerFailureVal],
      ['Emergency Brakes', 'Mechanical emergency brakes within 5 cm of free fall'],
      ['Landing Interlocks', 'Electro-mechanical interlocks at each landing'],
      ['Alarm System', 'Included'],
      ['Warranty', safetyWarrantyVal],
    ];

    const isStage4 = String(data.offerNo || '').trim().endsWith('-4');
    const elevatorPriceNum = Number(data.elevatorPrice) || 1100000;
    const specialPriceNum = Math.max(0, Number(data.specialElevatorPrice || 0));
    const discountNum = isStage4 && specialPriceNum > 0 ? Math.max(0, Number(data.elevatorDiscountPrice || 0)) : 0;
    const netSpecialAfterDiscount = Math.max(0, specialPriceNum - discountNum);
    const mrpPriceNum = elevatorPriceNum;
    const finalPriceNum = specialPriceNum > 0 ? netSpecialAfterDiscount : elevatorPriceNum;
    const gstPct = data.gstRate !== undefined ? data.gstRate : 18;
    const gstMult = 1 + Number(gstPct) / 100;
    const showMrpBracket = Boolean(data.showElevatorTotalInBracket);
    const showFinalBracket = Boolean(data.showSpecialElevatorTotalInBracket);
    const mrpTotalWithGst = Math.round(mrpPriceNum * gstMult);
    const finalTotalWithGst = Math.round(finalPriceNum * gstMult);

    const mrpDisplay = `Rs. ${formatINR(mrpPriceNum)} + ${gstPct}% GST${
      showMrpBracket ? ` (Rs. ${formatINR(mrpTotalWithGst)})` : ''
    }`;

    const showFinalDiscountBreakdown = Boolean(isStage4 && discountNum > 0 && specialPriceNum > 0);
    const finalPriceHtml = showFinalDiscountBreakdown
      ? `<div style="font-size:11px;line-height:1.3;font-weight:700;color:#ffffff;">Special Price: Rs. ${formatINR(specialPriceNum)}</div>` +
        `<div style="font-size:11px;line-height:1.3;font-weight:700;color:#ffffff;">Discount Price: - Rs. ${formatINR(discountNum)}</div>` +
        `<div style="font-size:12px;line-height:1.35;font-weight:700;color:#ffffff;">Total: Rs. ${formatINR(netSpecialAfterDiscount)} + ${gstPct}% GST${
          showFinalBracket ? ` (Rs. ${formatINR(finalTotalWithGst)})` : ''
        }</div>`
      : `Rs. ${formatINR(finalPriceNum)} + ${gstPct}% GST${
          showFinalBracket ? ` (Rs. ${formatINR(finalTotalWithGst)})` : ''
        }`;

    const deliveryTimeVal = data.deliveryTime?.trim() || '120 days post confirmation on drawings and finishes';
    const commercialWarrantyVal =
      data.warranty?.trim() || '05 years - manufacturing warranty + 1 Year Free Maintenance';
    const circleTerms = normalizeCirclePaymentTerms(data.paymentTerms);
    const bookingTerm = circleTerms.booking;
    const productionTerm = circleTerms.production;
    const readinessTerm = circleTerms.readiness;

    const specLabelTd = `width:356px;background:#acb8c6;border:1px solid #000000;padding:3.5px 8px;text-align:center;vertical-align:middle;font-family:${CIRCLE_FONT};font-size:10.5px;font-weight:400;color:#000000;line-height:1.25;`;
    const specValueTd = `width:300px;background:#ffffff;border:1px solid #000000;padding:3.5px 8px;text-align:center;vertical-align:middle;font-family:${CIRCLE_FONT};font-size:10.5px;font-weight:400;color:#000000;line-height:1.25;word-break:break-word;`;
    const specHeadTh = `background:#001f5d;border:1px solid #000000;padding:4px 8px;text-align:center;vertical-align:middle;font-family:${CIRCLE_FONT};font-size:13px;font-weight:600;color:#ffffff;`;

    const renderSpecRows = (rows: Array<[string, string]>) =>
      rows
        .map(
          ([label, val]) =>
            `<tr><td style="${specLabelTd}">${escapeHtml(label)}</td><td style="${specValueTd}">${escapeHtml(val)}</td></tr>`
        )
        .join('\n');

    const priceLabelTd = `width:166px;background:#24bac2;border:1px solid #ffffff;padding:5px 8px;text-align:center;vertical-align:middle;font-family:${CIRCLE_FONT};font-size:15px;font-weight:700;color:#ffffff;`;
    const priceValueTd = `width:490px;background:#24bac2;border:1px solid #ffffff;padding:5px 8px;text-align:center;vertical-align:middle;font-family:${CIRCLE_FONT};font-size:15px;font-weight:700;color:#ffffff;`;
    const termLabelTd = `width:166px;background:#ffffff;border:1px solid #000000;padding:4px 8px;text-align:center;vertical-align:middle;font-family:${CIRCLE_FONT};font-size:11px;font-weight:400;color:#000000;`;
    const termValueTd = `width:490px;background:#ffffff;border:1px solid #000000;padding:4px 8px;text-align:center;vertical-align:middle;font-family:${CIRCLE_FONT};font-size:11px;font-weight:400;color:#000000;line-height:1.35;`;

    return `<div class="page circle-page" id="p3" style="width:720px;height:1040px;position:relative;overflow:hidden;background:#ffffff;font-family:${CIRCLE_FONT};">
${bgLetterhead}
<div style="position:absolute;left:32px;top:110px;width:656px;z-index:10;font-family:${CIRCLE_FONT};color:#000000;">
  <div style="text-align:center;font-size:13px;font-weight:600;letter-spacing:0.3px;margin-bottom:6px;color:#000000;">
    TECHNICAL/CABIN SPECIFICATION
  </div>

  <table style="width:100%;border-collapse:collapse;table-layout:fixed;border:1px solid #000000;">
    <tbody>
      <tr>
        <th style="${specHeadTh}width:356px;">Feature</th>
        <th style="${specHeadTh}width:300px;">Details</th>
      </tr>
      ${renderSpecRows(cabinSpecRows)}
      <tr>
        <th style="${specHeadTh}width:356px;">Feature</th>
        <th style="${specHeadTh}width:300px;">Details</th>
      </tr>
      ${renderSpecRows(safetySpecRows)}
    </tbody>
  </table>

  <table style="width:100%;border-collapse:collapse;table-layout:fixed;border:1.3px solid #000000;margin-top:8px;">
    <tbody>
      <tr>
        <td style="${priceLabelTd}">MRP Price</td>
        <td style="${priceValueTd}">${escapeHtml(mrpDisplay)}</td>
      </tr>
      <tr>
        <td style="${priceLabelTd}border-bottom:1px solid #000000;">Final Price</td>
        <td style="${priceValueTd}border-bottom:1px solid #000000;">${finalPriceHtml}</td>
      </tr>
      <tr>
        <td style="${termLabelTd}">Time of delivery</td>
        <td style="${termValueTd}">${escapeHtml(deliveryTimeVal)}</td>
      </tr>
      <tr>
        <td style="${termLabelTd}">Warranty</td>
        <td style="${termValueTd}">${escapeHtml(commercialWarrantyVal)}</td>
      </tr>
      <tr>
        <td style="${termLabelTd}">Payment terms</td>
        <td style="${termValueTd}line-height:1.5;">
          <div>&bull; Booking amount - ${escapeHtml(bookingTerm)}</div>
          <div>&bull; Production amount - ${escapeHtml(productionTerm)}</div>
          <div>&bull; Readiness notification - ${escapeHtml(readinessTerm)}</div>
        </td>
      </tr>
    </tbody>
  </table>

  <div style="margin-top:8px;font-size:10.5px;font-weight:400;line-height:1.42;color:#000000;text-align:justify;padding:0 4px;">
    Note : Please be advised that unless this offer has been formally withdrawn prior to expiration, it shall remain valid for a duration of 10 days from the date of issuance. Upon your acceptance of this offer, the agreed price will remain in effect for a period extending 12 months from the date of submission.
  </div>
</div>

<div style="position:absolute;left:32px;top:892px;width:656px;z-index:10;display:flex;justify-content:space-between;align-items:flex-start;font-family:${CIRCLE_FONT};color:#000000;">
  <div style="width:280px;text-align:center;">
    <div style="font-size:12.5px;font-weight:400;color:#000000;margin-bottom:16px;">BDM Signature</div>
    <div style="font-size:12.5px;font-weight:400;color:#000000;">${escapeHtml(bdmName)}</div>
  </div>
  <div style="width:280px;text-align:center;">
    <div style="font-size:12.5px;font-weight:400;color:#000000;margin-bottom:16px;">Customer Signature</div>
    <div style="font-size:12.5px;font-weight:400;color:#000000;">${escapeHtml(clientName)}</div>
  </div>
</div>
</div>`;
  }

  if (pageIdx === 4) {
    // PAGE 5: Bank Details, Terms & Conditions, Acceptance Table — centered cells & uniform font
    const deliveryDays = data.deliveryDays || (data.deliveryTime ? parseDeliveryDays(data.deliveryTime) : 120) || 120;
    const clientSignName = data.clientSignatoryName?.trim() || clientName;
    const clientDate = data.clientSignDate?.trim() || offerDate;
    const alphaSignName = data.alphaSignatoryName?.trim() || bdmName;
    const alphaDate = data.alphaSignDate?.trim() || offerDate;

    const accHeadTh = `width:50%;background:#24bac2;border:1px solid #000000;padding:8px 10px;text-align:center;vertical-align:middle;font-family:${CIRCLE_FONT};font-size:13px;font-weight:600;color:#ffffff;`;
    const accCellTd = `width:50%;background:#ffffff;border:1px solid #000000;padding:9px 10px;text-align:center;vertical-align:middle;font-family:${CIRCLE_FONT};font-size:12px;font-weight:400;color:#000000;`;

    return `<div class="page circle-page" id="p4" style="width:720px;height:1040px;position:relative;overflow:hidden;background:#ffffff;font-family:${CIRCLE_FONT};">
${bgLetterhead}
<div style="position:absolute;left:42px;top:114px;width:636px;z-index:10;font-family:${CIRCLE_FONT};color:#000000;">
  <div style="margin-bottom:18px;font-size:13px;font-weight:400;line-height:1.5;color:#000000;">
    <div style="font-size:15px;font-weight:600;margin-bottom:4px;">Bank Details :</div>
    <div>RANALPHA ELEVATORS PRIVATE LIMITED</div>
    <div>Bank: IDFC Bank</div>
    <div>A/C NO: 70070070031</div>
    <div>IFSC CODE: IDFB0080106</div>
    <div>Branch: ANNA NAGAR</div>
  </div>

  <div style="font-size:13px;font-weight:600;margin-bottom:8px;color:#000000;">Terms and Conditions</div>

  <div style="font-size:11.5px;font-weight:400;line-height:1.48;color:#000000;">
    <div style="margin-bottom:8px;">
      <div>1. Transportation :</div>
      <div style="padding-left:20px;">&#9642; Transportation and delivery will be arranged and borne by Alpha Elevators.</div>
      <div style="padding-left:20px;">&#9642; All goods are dispatched from our facility in Bengaluru, unloading of materials support from Customer.</div>
    </div>

    <div style="margin-bottom:8px;">
      <div>2. Timeline for Material Readiness :</div>
      <div style="padding-left:20px;">&#9642; The kit will be ready within ${escapeHtml(deliveryDays)} days from the date of receiving confirmation on finishes and final measurements.</div>
    </div>

    <div style="margin-bottom:8px;">
      <div>3. Order Confirmation :</div>
      <div style="padding-left:20px;">&#9642; All orders must be confirmed via email, including approvals of finishes and final measurements, to initiate production.</div>
    </div>

    <div style="margin-bottom:8px;">
      <div>4. Warranty &amp; Liability :</div>
      <div style="padding-left:20px;">&#9642; Warranty and liability clauses will be as per the standard warranty policy of Alpha Elevators.</div>
    </div>

    <div style="margin-bottom:8px;">
      <div>5. Force Majeure :</div>
      <div style="padding-left:20px;">&#9642; Alpha Elevators will not be held liable for delays or failures in delivery due to unforeseen circumstances beyond our control, such as natural calamities, strikes, or government regulations.</div>
    </div>

    <div style="margin-bottom:8px;">
      <div>6. Dispute Resolution :</div>
      <div style="padding-left:20px;">&#9642; Any disputes arising from this transaction will be subject to the jurisdiction of the courts at Chennai.</div>
    </div>

    <div>
      <div>7. Manufacturing &amp; Services :</div>
      <div style="padding-left:20px;">&#9642; The lift is manufactured with premium components sourced from renowned brands Flit icon ensuring superior quality, safety, and long-lasting performance, with complete installation, warranty, and maintenance services provided by Alpha Elevators.</div>
    </div>
  </div>
</div>

<table style="position:absolute;left:42px;top:794px;width:636px;z-index:10;border-collapse:collapse;table-layout:fixed;border:1px solid #000000;font-family:${CIRCLE_FONT};">
  <thead>
    <tr>
      <th style="${accHeadTh}">Accepted by Client</th>
      <th style="${accHeadTh}">Accepted by Alpha Elevators</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td style="${accCellTd}">Name: ${escapeHtml(clientSignName)}</td>
      <td style="${accCellTd}">Name: ${escapeHtml(alphaSignName)}</td>
    </tr>
    <tr>
      <td style="${accCellTd}">Signature:</td>
      <td style="${accCellTd}">Signature:</td>
    </tr>
    <tr>
      <td style="${accCellTd}">Date: ${escapeHtml(clientDate)}</td>
      <td style="${accCellTd}">Date: ${escapeHtml(alphaDate)}</td>
    </tr>
  </tbody>
</table>
</div>`;
  }

  return '';
}
