const site = 'Участок ДЦ Сонково — Пола';
const legend = 'Х — дежурство  ·  В — выходной  ·  О — очередной отпуск  ·  У — учебный отпуск  ·  б/с — отпуск без содержания';
const calendarLegend = 'Бежевый фон — выходной по календарю  ·  Дежурство с 08:00 до 08:00 следующих суток';
const contactsTitle = 'Контакты сотрудников';
const contactColumns = [
  ['name', 'ФИО'],
  ['locality', 'Населённый пункт'],
  ['street', 'Улица'],
  ['address', 'Дом, квартира'],
  ['mobile', 'Мобильный телефон'],
  ['phone', 'Ж. д. / городской телефон'],
];
const palette = {
  ink: '20342B', dark: '173F32', muted: '54665B', line: 'DCE5DD', header: 'ECF2EA',
  white: 'FFFFFF', alternate: 'F7F9F4', weekend: 'F8F0DF', weekendInk: '74592C',
};
const marks = new Map([
  ['Х', ['D9EADD', '194F3B']],
  ['В', ['EFE1BB', '68471A']],
  ['О', ['EEE3F4', '594474']],
  ['У', ['DFEAF2', '295474']],
  ['б/с', ['F2E8E1', '634E46']],
]);
const mime = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};

function colors(code, day, row) {
  return marks.get(code) ?? [
    day?.off ? palette.weekend : row % 2 ? palette.alternate : palette.white,
    palette.ink,
  ];
}

function styleCell(cell, fill, color, options = {}) {
  const { bold = false, size = 10, horizontal = 'center', wrapText = false } = options;
  const side = { style: 'thin', color: { argb: 'FF' + palette.line } };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + fill } };
  cell.font = { name: 'Calibri', size, bold, color: { argb: 'FF' + color } };
  cell.alignment = { vertical: 'middle', horizontal, wrapText, indent: horizontal === 'left' ? 1 : 0 };
  cell.border = { bottom: side, right: side };
}

async function buildExcel(report) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ДЦ Навигатор';
  const sheet = workbook.addWorksheet('График дежурств', {
    views: [{ state: 'frozen', ySplit: 6, showGridLines: false }],
    pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '5:6' },
  });
  const lastColumn = Math.max(report.days.length, 28) + 2;
  sheet.getColumn(1).width = 2;
  sheet.getColumn(2).width = 32;
  for (let column = 3; column <= lastColumn; column++) sheet.getColumn(column).width = 4.7;

  function banner(row, value, fill, color, options = {}) {
    sheet.mergeCells(row, 2, row, lastColumn);
    const cell = sheet.getCell(row, 2);
    cell.value = value;
    styleCell(cell, fill, color, { horizontal: 'left', ...options });
  }

  sheet.getRow(2).height = 29;
  banner(2, 'График дежурств', palette.dark, palette.white, { bold: true, size: 15 });
  sheet.getRow(3).height = 23;
  banner(3, report.monthLabel + ' · ' + site, palette.header, palette.ink, { bold: true });

  sheet.getRow(5).height = 21;
  sheet.getRow(6).height = 17;
  sheet.mergeCells(5, 2, 6, 2);
  const name = sheet.getCell(5, 2);
  name.value = 'Сотрудник';
  styleCell(name, palette.header, palette.ink, { bold: true, horizontal: 'left' });
  report.days.forEach((day, index) => {
    const column = index + 3;
    const number = sheet.getCell(5, column);
    number.value = day.number;
    number.numFmt = '00';
    const weekday = sheet.getCell(6, column);
    weekday.value = day.weekday;
    const fill = day.off ? palette.weekend : palette.header;
    const color = day.off ? palette.weekendInk : palette.ink;
    styleCell(number, fill, color, { bold: true });
    styleCell(weekday, fill, color, { size: 9 });
  });

  report.employees.forEach((employee, index) => {
    const row = index + 7;
    const employeeCell = sheet.getCell(row, 2);
    employeeCell.value = employee.name;
    sheet.getRow(row).height = Math.max(23, Math.ceil(employee.name.length / 28) * 14 + 5);
    styleCell(employeeCell, ...colors('', null, index), { bold: true, horizontal: 'left', wrapText: true });
    report.days.forEach((day, dayIndex) => {
      const code = employee.marks[dayIndex];
      const cell = sheet.getCell(row, dayIndex + 3);
      cell.value = code || null;
      styleCell(cell, ...colors(code, day, index), { bold: Boolean(code) });
    });
  });
  if (!report.employees.length) banner(7, 'Сотрудников нет', palette.alternate, palette.muted);

  const legendRow = Math.max(11, report.employees.length + 8);
  sheet.getRow(legendRow).height = 22;
  banner(legendRow, legend, palette.header, palette.ink, { wrapText: true });
  sheet.getRow(legendRow + 1).height = 21;
  banner(legendRow + 1, calendarLegend, palette.white, palette.muted, { wrapText: true });
  const contactsRow = legendRow + 3;
  sheet.getRow(contactsRow).height = 24;
  banner(contactsRow, contactsTitle, palette.dark, palette.white, { bold: true, size: 12 });

  // The contacts reuse the name column and groups of day columns.
  const contactStarts = [2, 3, 7, 12, 17, 24, lastColumn + 1];
  const headerRow = contactsRow + 1;
  sheet.getRow(headerRow).height = 31;
  const contacts = contactColumns.map(([key, label], index) => {
    const first = contactStarts[index];
    const last = contactStarts[index + 1] - 1;
    let width = 0;
    for (let column = first; column <= last; column++) width += sheet.getColumn(column).width;
    return { key, label, first, last, characters: Math.floor(width * 0.72) };
  });

  function contactCell(row, { first, last }, value, fill, bold = false) {
    if (first < last) sheet.mergeCells(row, first, row, last);
    const cell = sheet.getCell(row, first);
    cell.value = value;
    styleCell(cell, fill, palette.ink, { horizontal: 'left', wrapText: true, bold });
    return cell;
  }

  contacts.forEach(column => contactCell(headerRow, column, column.label, palette.header, true));
  report.employees.forEach((employee, index) => {
    const row = headerRow + index + 1;
    const [fill] = colors('', null, index);
    let lines = 1;
    contacts.forEach(column => {
      const { key, characters } = column;
      const value = String(employee[key] ?? '');
      const cell = contactCell(row, column, value, fill, key === 'name');
      if (key === 'mobile' || key === 'phone') cell.numFmt = '@';
      lines = Math.max(lines, Math.ceil(value.length / characters));
    });
    sheet.getRow(row).height = Math.max(23, lines * 14 + 5);
  });
  if (!report.employees.length) {
    sheet.getRow(headerRow + 1).height = 23;
    banner(headerRow + 1, 'Сотрудников нет', palette.alternate, palette.muted);
  }

  const lastContactRow = headerRow + Math.max(1, report.employees.length);
  const signerHeadingRow = lastContactRow + 2;
  const signatureRow = signerHeadingRow + 1;
  const signatureLabelsRow = signatureRow + 1;
  sheet.getRow(signerHeadingRow).height = 18;
  sheet.getRow(signatureRow).height = 24;
  sheet.getRow(signatureLabelsRow).height = 16;

  const signerHeading = sheet.getCell(signerHeadingRow, 2);
  signerHeading.value = 'Составил';
  signerHeading.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF' + palette.dark } };
  signerHeading.alignment = { vertical: 'middle' };
  const signatureFields = [['Должность', 2, 10], ['Подпись', 12, 17], ['ФИО', 19, lastColumn]];
  const signatureRule = { style: 'thin', color: { argb: 'FF' + palette.muted } };
  for (const [label, first, last] of signatureFields) {
    sheet.mergeCells(signatureRow, first, signatureRow, last);
    const field = sheet.getCell(signatureRow, first);
    field.border = { bottom: signatureRule };
    field.alignment = { vertical: 'bottom', horizontal: 'left', wrapText: true };

    sheet.mergeCells(signatureLabelsRow, first, signatureLabelsRow, last);
    const caption = sheet.getCell(signatureLabelsRow, first);
    caption.value = label;
    caption.font = { name: 'Calibri', size: 9, color: { argb: 'FF' + palette.muted } };
    caption.alignment = { vertical: 'middle', horizontal: 'center' };
  }

  sheet.pageSetup.printArea = 'B2:' + sheet.getCell(signatureLabelsRow, lastColumn).address;
  return new Blob([await workbook.xlsx.writeBuffer()], { type: mime.xlsx });
}

function buildPdfContacts(employees) {
  const span = contactColumns.length;
  const emptyCells = () => contactColumns.slice(1).map(() => '');
  const body = [
    [
      { text: contactsTitle, colSpan: span, bold: true, fontSize: 11, color: '#' + palette.white, fillColor: '#' + palette.dark },
      ...emptyCells(),
    ],
    contactColumns.map(([, label]) => ({ text: label, bold: true, fillColor: '#' + palette.header })),
    ...employees.map((employee, index) => {
      const fillColor = '#' + colors('', null, index)[0];
      return contactColumns.map(([field]) => ({ text: employee[field] ?? '', bold: field === 'name', fillColor }));
    }),
  ];
  if (!employees.length) {
    body.push([{ text: 'Сотрудников нет', colSpan: span, color: '#' + palette.muted }, ...emptyCells()]);
  }

  return {
    margin: [0, 14, 0, 0],
    fontSize: 9,
    table: {
      headerRows: 2,
      keepWithHeaderRows: 1,
      dontBreakRows: true,
      widths: ['22%', '14%', '15%', '16%', '17%', '16%'],
      body,
    },
    layout: {
      hLineWidth: () => 0.5,
      vLineWidth: () => 0.5,
      hLineColor: () => '#' + palette.line,
      vLineColor: () => '#' + palette.line,
      paddingLeft: () => 7,
      paddingRight: () => 7,
      paddingTop: () => 5,
      paddingBottom: () => 5,
    },
  };
}

function buildPdfSignature() {
  const fields = ['Должность', '', 'Подпись', '', 'ФИО'];
  return {
    unbreakable: true,
    margin: [0, 16, 0, 0],
    stack: [
      { text: 'Составил', fontSize: 10, bold: true, color: '#' + palette.dark },
      {
        table: {
          widths: ['*', 12, 144, 12, '*'],
          heights: [20, 12],
          body: [
            fields.map(label => ({ text: '', border: [false, false, false, Boolean(label)] })),
            fields.map(text => ({ text, alignment: 'center', fontSize: 8, color: '#' + palette.muted })),
          ],
        },
        layout: {
          defaultBorder: false,
          hLineWidth: () => 0.6,
          hLineColor: () => '#' + palette.muted,
        },
      },
    ],
  };
}

async function buildPdf(report) {
  const [{ default: pdfMake }, { default: vfs }] = await Promise.all([
    import('pdfmake/build/pdfmake.js'),
    import('pdfmake/build/vfs_fonts.js'),
  ]);
  pdfMake.addVirtualFileSystem(vfs);
  pdfMake.setUrlAccessPolicy(() => false);
  const body = [[
    { text: 'Сотрудник', bold: true, fillColor: '#' + palette.header, margin: [5, 5] },
    ...report.days.map(day => ({
      text: String(day.number).padStart(2, '0') + '\n' + day.weekday, alignment: 'center', bold: true,
      fillColor: '#' + (day.off ? palette.weekend : palette.header),
      color: '#' + (day.off ? palette.weekendInk : palette.ink), fontSize: 8,
    })),
  ]];

  report.employees.forEach((employee, index) => {
    body.push([
      { text: employee.name, bold: true, margin: [5, 2], fillColor: '#' + colors('', null, index)[0] },
      ...report.days.map((day, dayIndex) => {
        const code = employee.marks[dayIndex];
        const [fill, color] = colors(code, day, index);
        return { text: code, alignment: 'center', bold: Boolean(code), margin: [0, 2], fillColor: '#' + fill, color: '#' + color };
      }),
    ]);
  });
  if (!report.employees.length) {
    body.push([{ text: 'Сотрудников нет', colSpan: report.days.length + 1, margin: [5, 2] }, ...report.days.map(() => '')]);
  }

  return pdfMake.createPdf({
    info: { title: 'График дежурств · ' + report.monthLabel, author: 'ДЦ Навигатор' },
    pageSize: 'A4',
    pageOrientation: 'landscape',
    pageMargins: [28, 28, 28, 34],
    defaultStyle: { font: 'Roboto', fontSize: 9, color: '#' + palette.ink },
    footer: (page, pages) => ({
      text: page + ' / ' + pages, alignment: 'right',
      margin: [28, 9], color: '#' + palette.muted, fontSize: 8,
    }),
    content: [
      {
        alignment: 'center',
        margin: [0, 0, 0, 15],
        stack: [
          { text: 'График дежурств', fontSize: 22, bold: true, color: '#' + palette.dark },
          { text: report.monthLabel, fontSize: 12, bold: true, margin: [0, 4, 0, 0] },
          { text: site, fontSize: 10, margin: [0, 2, 0, 0], color: '#' + palette.muted },
        ],
      },
      {
        table: { headerRows: 1, dontBreakRows: true, keepWithHeaderRows: 1, widths: ['*', ...report.days.map(() => 18)], body },
        layout: {
          hLineWidth: () => 0.5, vLineWidth: () => 0.5,
          hLineColor: () => '#' + palette.line, vLineColor: () => '#' + palette.line,
          paddingLeft: () => 1.5, paddingRight: () => 1.5, paddingTop: () => 4, paddingBottom: () => 4,
        },
      },
      { text: legend, fontSize: 8, margin: [0, 12, 0, 4] },
      { text: calendarLegend, fontSize: 8, color: '#' + palette.muted },
      buildPdfContacts(report.employees),
      buildPdfSignature(),
    ],
  }).getBlob();
}

function readDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export async function saveDutyReport(report) {
  const { format, year, month } = report;
  const validYear = Number.isInteger(year) && year >= 1900 && year <= 9999;
  const validMonth = Number.isInteger(month) && month >= 1 && month <= 12;
  if (!Object.hasOwn(mime, format) || !validYear || !validMonth) throw new Error('Invalid period or format');
  const filename = globalThis.nextDutyDownloadName(format);
  const blob = await (format === 'xlsx' ? buildExcel(report) : buildPdf(report));
  if (window.Capacitor?.getPlatform() === 'android') {
    try {
      window.dcDutyExportContents = await readDataUrl(blob);
      const { saved } = await window.Capacitor.Plugins.DutyBackup.saveExport({ filename });
      return saved;
    } finally {
      delete window.dcDutyExportContents;
    }
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}
