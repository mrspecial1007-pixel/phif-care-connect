// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useCardChangeQueue } from "../phif-card-change.queue";
import type { CardChangeReview } from "../phif-card-change.functions";
const session=vi.hoisted(()=>({data:{unlocked:true,pharmacy:{id:"a"},user:{id:"u",role:"admin"}} as any,isError:false}));
vi.mock("../queries",()=>({useSession:()=>session}));
afterEach(()=>{cleanup();session.data={unlocked:true,pharmacy:{id:"a"},user:{id:"u",role:"admin"}};session.isError=false;});
it("discards old-session responses, including logout and login to the same pharmacy",()=>{
  const {result,rerender}=renderHook(()=>useCardChangeQueue());
  const oldSetter=result.current[1];const rows=[{card_number:"0001"}] as CardChangeReview[];
  act(()=>oldSetter(rows));expect(result.current[0]).toEqual(rows);
  session.data={unlocked:false};rerender();expect(result.current[0]).toEqual([]);
  session.data={unlocked:true,pharmacy:{id:"a"},user:{id:"u",role:"admin"}};rerender();
  act(()=>oldSetter(rows));expect(result.current[0]).toEqual([]);
  act(()=>result.current[1](rows));expect(result.current[0]).toEqual(rows);
  session.data={...session.data,pharmacy:{id:"b"}};rerender();expect(result.current[0]).toEqual([]);
});
it("hides patient facts after session verification fails or permissions change",()=>{
  const {result,rerender}=renderHook(()=>useCardChangeQueue());
  act(()=>result.current[1]([{card_number:"0001"}] as CardChangeReview[]));
  session.isError=true;rerender();expect(result.current[0]).toEqual([]);
  session.isError=false;session.data.user.role="employee";rerender();expect(result.current[0]).toEqual([]);
});
