#!/usr/bin/env node
/**
 * Auto-generates dashboard-data.json and reports.json from war report HTML files.
 * Run this before each deploy so the dashboard stays up to date.
 */

const fs = require('fs');
const path = require('path');

const REPORTS_DIR = path.join(__dirname, '..', 'reports');
const OUTPUT_DASHBOARD = path.join(__dirname, '..', 'dashboard-data.json');
const OUTPUT_REPORTS = path.join(__dirname, '..', 'reports.json');

function parseReport(filePath) {
  const content = fs.readFileSync(filePath, 'utf-8');
  const fileName = path.basename(filePath);

  // Extract date from filename (e.g. 2026-04-15.html)
  const date = fileName.replace('.html', '');

  // Extract war ID: "war <strong>40013</strong>"
  const warIdMatch = content.match(/war\s+<strong>(\d+)<\/strong>\s+between/);
  const warId = warIdMatch ? parseInt(warIdMatch[1]) : null;

  // Extract opponent: "between <strong>X</strong> and <strong>Arise</strong>"
  const opponentMatch = content.match(/between\s+<strong>([^<]+)<\/strong>\s+and\s+<strong>([^<]+)<\/strong>/);
  let opponent = null;
  if (opponentMatch) {
    // The opponent is whichever side is NOT "Arise"
    opponent = opponentMatch[2] === 'Arise' ? opponentMatch[1] : opponentMatch[2];
  }
  const title = opponent ? `Arise vs ${opponent}` : `War ${warId}`;

  // Extract outcome: "War outcome for your faction: <strong>Victory</strong>"
  const outcomeMatch = content.match(/War outcome for your faction:\s*<strong>(\w+)<\/strong>/);
  const outcome = outcomeMatch ? outcomeMatch[1] : 'Unknown';

  // Extract total hits: "Total hits done: <strong>1165</strong>"
  const totalHitsMatch = content.match(/Total hits done:\s*<strong>(\d+)<\/strong>/);
  const totalHits = totalHitsMatch ? parseInt(totalHitsMatch[1]) : 0;

  // Extract total respect: "Total respect earned: <strong>5433.54</strong>"
  const respectMatch = content.match(/Total respect earned:\s*<strong>([\d.]+)<\/strong>/);
  const respect = respectMatch ? parseFloat(respectMatch[1]) : 0;

  // Extract earnings: "Total earnings: <strong>766.2 M</strong>"
  const earningsMatch = content.match(/Total earnings:\s*<strong>([^<]+)<\/strong>/);
  const earnings = earningsMatch ? earningsMatch[1].trim() : '0';

  // Parse all HTMLWidgets JSON data blocks
  const widgetRegex = /<script type="application\/json" data-for="([^"]+)">(.*?)<\/script>/g;
  let match;
  const widgets = [];
  while ((match = widgetRegex.exec(content)) !== null) {
    try {
      widgets.push({ id: match[1], data: JSON.parse(match[2]) });
    } catch (e) {
      // skip malformed JSON
    }
  }

  // Find the member performance table (has columns: Name, Total_Hits, Contribution, ..., Net_Score)
  let perfWidget = null;
  let activityWidget = null;

  for (const w of widgets) {
    const colDefs = w.data.x?.options?.columnDefs || [];
    const colNames = colDefs.filter(c => c.name).map(c => c.name);

    if (colNames.includes('Total_Hits') && colNames.includes('Contribution') && colNames.includes('Net_Score')) {
      perfWidget = w;
    }
    if (colNames.includes('Activity') && colNames.includes('Hospital')) {
      activityWidget = w;
    }
  }

  const members = [];

  if (perfWidget) {
    const colDefs = perfWidget.data.x.options.columnDefs.filter(c => c.name);
    const cols = perfWidget.data.x.data;

    // Build column name to index map
    const colMap = {};
    for (const cd of colDefs) {
      if (cd.name && cd.name.trim()) {
        colMap[cd.name] = cd.targets;
      }
    }

    // Build activity lookup by name
    const activityLookup = {};
    if (activityWidget) {
      const actColDefs = activityWidget.data.x.options.columnDefs.filter(c => c.name);
      const actCols = activityWidget.data.x.data;
      const actColMap = {};
      for (const cd of actColDefs) {
        if (cd.name && cd.name.trim()) {
          actColMap[cd.name] = cd.targets;
        }
      }
      const nameIdx = actColMap['Name'];
      const actIdx = actColMap['Activity'];
      const hospIdx = actColMap['Hospital'];

      if (nameIdx !== undefined && actCols[nameIdx]) {
        for (let i = 0; i < actCols[nameIdx].length; i++) {
          const name = actCols[nameIdx][i];
          activityLookup[name] = {
            activity: actIdx !== undefined && actCols[actIdx] ? actCols[actIdx][i] : 0,
            hospital: hospIdx !== undefined && actCols[hospIdx] ? actCols[hospIdx][i] : 0
          };
        }
      }
    }

    const nameIdx = colMap['Name'];
    const numMembers = cols[nameIdx] ? cols[nameIdx].length : 0;

    for (let i = 0; i < numMembers; i++) {
      const name = cols[colMap['Name']][i];
      const actData = activityLookup[name] || { activity: 0, hospital: 0 };

      members.push({
        name,
        totalHits: toNum(cols[colMap['Total_Hits']]?.[i]),
        contribution: toNum(cols[colMap['Contribution']]?.[i]),
        warHits: toNum(cols[colMap['War_Hits']]?.[i]),
        nonWarHits: toNum(cols[colMap['Non_War_Hits']]?.[i]),
        assists: toNum(cols[colMap['Assists']]?.[i]),
        respect: toNum(cols[colMap['Respect']]?.[i]),
        respectPerHit: toNum(cols[colMap['Respect_Per_Hit']]?.[i]),
        respectLost: toNum(cols[colMap['Respect_Lost']]?.[i]),
        scoreUp: toNum(cols[colMap['Score_Up']]?.[i]),
        scoreDown: toNum(cols[colMap['Score_Down']]?.[i]),
        netScore: toNum(cols[colMap['Net_Score']]?.[i]),
        activity: toNum(actData.activity),
        hospital: toNum(actData.hospital)
      });
    }
  }

  return {
    file: fileName,
    date,
    title,
    warId,
    outcome,
    totalHits,
    respect,
    earnings,
    memberCount: members.length,
    members
  };
}

function toNum(val) {
  if (val === null || val === undefined) return 0;
  const n = parseFloat(val);
  return isNaN(n) ? 0 : Math.round(n * 100) / 100;
}

function main() {
  // Find all HTML report files
  const files = fs.readdirSync(REPORTS_DIR)
    .filter(f => f.endsWith('.html'))
    .sort();

  console.log(`Found ${files.length} war report(s) in reports/`);

  const wars = [];
  const membersMap = {};

  for (const file of files) {
    const filePath = path.join(REPORTS_DIR, file);
    console.log(`  Parsing ${file}...`);
    const war = parseReport(filePath);
    wars.push(war);

    // Build per-member aggregation
    for (const m of war.members) {
      if (!membersMap[m.name]) {
        membersMap[m.name] = { name: m.name, wars: [] };
      }
      membersMap[m.name].wars.push({
        date: war.date,
        warId: war.warId,
        title: war.title,
        outcome: war.outcome,
        ...m
      });
    }
  }

  // Write dashboard-data.json
  const dashboardData = { wars, members: membersMap };
  fs.writeFileSync(OUTPUT_DASHBOARD, JSON.stringify(dashboardData));
  console.log(`\nGenerated dashboard-data.json (${wars.length} wars, ${Object.keys(membersMap).length} members)`);

  // Write reports.json (metadata only, no members)
  const reportsData = wars.map(w => ({
    file: w.file,
    date: w.date,
    title: w.title,
    warId: w.warId,
    outcome: w.outcome,
    totalHits: w.totalHits,
    respect: w.respect,
    earnings: w.earnings
  }));
  fs.writeFileSync(OUTPUT_REPORTS, JSON.stringify(reportsData, null, 2));
  console.log(`Generated reports.json`);
}

main();
