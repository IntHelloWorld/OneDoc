import { describe,expect,it } from "vitest";
import type { DocBlock, RepeatRow } from "../../types/document";
import type { WritingFieldForm } from "../../types/style";
import { patternIssue, repeatIssue, repeatRowsJson, sameFixedSkeleton } from "../repeatRows";
import { writingMarkerIssue } from "../writingFields";

const key = "f_" + "b".repeat(32);
const id = (n:number) => "r_" + String(n).padStart(32,"0");
const instance = (n:number,value?:string):RepeatRow => ({ id:id(n),values:value ? { [key]:value } : {} });
const edges = { prefixIds:["A"],suffixIds:["B"] };
const occurrences = ["A","B"].map(blockId => ({
  key,blockId,occurrenceId:"o_"+blockId.toLowerCase().repeat(32),cell:{ row:0,col:1 },
}));
const form: WritingFieldForm = {
  definitions:[{ key,label:"Entry" }],occurrences,
  repeatRows:occurrences.map(o => ({ blockId:o.blockId,patternRow:0,beforeRow:1,occurrenceIds:[o.occurrenceId] })),
};
function table(i:number,repeatRows?:RepeatRow[]):Extract<DocBlock,{ type:"table" }> {
  const { blockId,occurrenceId } = occurrences[i];
  return {
    id:blockId,type:"table",headers:[],rows:[["Fixed","\ufffc"]],
    rowRuns:[[[{ text:"Fixed" }],[{ text:"\ufffc",fieldRef:occurrenceId }]]],
    grid:repeatRows ? { repeatRows } : {},
  };
}

describe("protected repeated row identity and grid limits", () => {
  it("keeps per-table append order, distinct document IDs and canonical ASCII key order", () => {
    const a = table(0,[instance(3,"A"),instance(1)]);
    const b = table(1,[instance(2)]);
    expect(repeatIssue([a,b],edges,form)).toBeNull();
    expect(repeatIssue([a,table(1,[instance(3)])],edges,form)).toBeTruthy();
    expect(repeatIssue([a,b],edges,{ ...form,repeatRows:[...form.repeatRows!].reverse() })).toBeTruthy();
    expect(repeatIssue([a,b],{ ...edges,prefixIds:[] },form)).toBeTruthy();
    expect(repeatIssue([a,b])).toBeTruthy();
    expect(writingMarkerIssue([a,b],form)).toBeTruthy();
    expect(repeatRowsJson([{ id:id(3),values:{ z:"last",a:"first" } },instance(1)])).toBe(
      JSON.stringify([{ id:id(3),values:{ a:"first",z:"last" } },instance(1)]));
  });

  it("refuses unknown keys, extra attributes, empty arrays, invalid row IDs and non-canonical empty strings", () => {
    const row = instance(1);
    for (const rows of [
      [], [row,row], [{ ...row,id:"r_bad" }], [{ ...row,extra:{} }],
      [{ ...row,values:{ unknown:"x" } }], [{ ...row,values:{ [key]:"" } }], [instance(1,"\\r\n")],
    ]) {
      expect(repeatIssue([table(0,rows),table(1)],edges,form)).toBeTruthy();
    }
  });

  it("rejects a substituted prefix, prefilled tail, skeleton change or mixed history frame", () => {
    const original = [table(0,[instance(1),instance(2)])];
    expect(sameFixedSkeleton(original,[table(0,[instance(1)])])).toBe(true);
    expect(sameFixedSkeleton(original,[table(0,[instance(1,"A"),instance(2)])])).toBe(true);
    for (const next of [
      table(0,[instance(1),instance(2),instance(3,"filled")]),table(0,[instance(2),instance(1)]),
      table(0,[instance(1,"A"),instance(2,"B")]),{ ...original[0],rows:[["Changed","\ufffc"]] },
    ]) expect(sameFixedSkeleton(original,[next])).toBe(false);
  });

  it("counts header, slots, paragraphs and UTF-8 cost against expanded bounds", () => {
    const block = table(0);
    expect(patternIssue(block,0,1,4095)).toBeUndefined();
    expect(patternIssue(block,0,1,4096)).toBeTruthy();
    expect(patternIssue({ ...block,headers:["A","B"] },1,2,4095)).toBeTruthy();
    const wide = { ...block,rows:[Array(17).fill("")],rowRuns:undefined };
    expect(patternIssue(wide,0,1,4095)).toBeTruthy();
    const tall = { ...block,rows:[["\n".repeat(16),"\ufffc"]],rowRuns:undefined,
      grid:{ cells:[{ row:0,col:0,paragraphs:true as const }] } };
    expect(patternIssue(tall,0,1,4095)).toContain("段落");
    const filled = Array.from({ length:700 },(_,i) => instance(i,"文".repeat(4096)));
    expect(repeatIssue([table(0,filled),table(1)],edges,form)).toContain("8 MiB");
  });
});
