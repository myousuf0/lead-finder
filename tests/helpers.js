import { Readable } from 'node:stream';
import { loadConfig } from '../src/util.js';
import { openCsv } from '../src/csv.js';

export const config = loadConfig();

export const DAWESTINE_LINE = '8121493,DAWESTINE LLC,11/01/2026,Nassau,New York,DOMESTIC LIMITED LIABILITY COMPANY,Antoniel Cenat,114 North Bayview Avenue,,Freeport,NY,11520';

export const HEADER = '"DOS ID","Current Entity Name","Initial DOS Filing Date","County","Jurisdiction","Entity Type","DOS Process Name","DOS Process Address 1","DOS Process Address 2","DOS Process City","DOS Process State","DOS Process Zip","CEO Name","CEO Address 1","CEO Address 2","CEO City","CEO State","CEO Zip","Registered Agent Name","Registered Agent Address 1","Registered Agent Address 2","Registered Agent City","Registered Agent State","Registered Agent Zip","Location Name","Location Address 1","Location Address 2","Location City","Location State","Location Zip"';

export async function readAll(text) {
  const csv = await openCsv(Readable.from([text]));
  const rows = [];
  for await (const r of csv.rows) rows.push(r);
  return { csv, rows };
}
