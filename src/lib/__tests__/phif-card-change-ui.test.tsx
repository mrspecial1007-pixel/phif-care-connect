// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PhifCardChangeReview } from "@/components/PhifCardChangeReview";
import type { CardChangeReview } from "../phif-card-change.functions";
const mocks=vi.hoisted(()=>({approve:vi.fn(),dismiss:vi.fn()}));
vi.mock("@tanstack/react-start",()=>({useServerFn:(fn:unknown)=>fn}));
vi.mock("../phif-invoices.functions",()=>({linkPhifInvoicesToPatient:mocks.approve}));
vi.mock("../phif-card-change.functions",()=>({dismissPhifCardChange:mocks.dismiss}));
const review:CardChangeReview={card_number:"0002",patient_id:"p",fingerprint:"a".repeat(32),decision:"pending",snapshot:{card:"0002",
  patient:{id:"p",patient_name:"Test patient",insurance_card_number:"0001",is_archived:false,review_status:"ok"},
  invoices:[{id:"i",beneficiary_name:"Invoice name",insurance_card_number:"0002",patient_id:null,review_status:"pending",dispensing_date:"2026-12-01"}]}};
const clients:QueryClient[]=[];
function setup(rows=[review]) {
  const client=new QueryClient();clients.push(client);
  const onChange=vi.fn(); const invalidate=vi.spyOn(client,"invalidateQueries");
  render(<QueryClientProvider client={client}><PhifCardChangeReview reviews={rows} onChange={onChange}/></QueryClientProvider>);
  return {onChange,invalidate};
}
afterEach(()=>{cleanup();clients.splice(0).forEach(c=>c.clear());vi.clearAllMocks();});
it("closed queue performs no reads or writes",()=>{setup([]);expect(mocks.approve).not.toHaveBeenCalled();expect(mocks.dismiss).not.toHaveBeenCalled();});
it("shows identity facts and sends explicit confirmation to the existing link operation",async()=>{
  mocks.approve.mockResolvedValue({ok:true}); const {onChange,invalidate}=setup();
  for(const value of ["Test patient","Invoice name","0001","0002"])expect(screen.getByText(value)).toBeTruthy();
  expect(mocks.approve).not.toHaveBeenCalled();fireEvent.click(screen.getByText("نعم، نفس المستفيد"));
  await waitFor(()=>expect(onChange).toHaveBeenCalledWith([]));
  expect(mocks.approve).toHaveBeenCalledWith({data:{patient_id:"p",insurance_card_number:"0002",fingerprint:review.fingerprint,confirm_card_mismatch:true}});
  const predicate=invalidate.mock.calls[0][0]!.predicate!;
  for(const key of ["patient_status","patient_due_tracks","patient_insurance_cards","patient_phif_medication_profile","phif_review_cases","dashboard"])
    expect(predicate({queryKey:[key]} as any)).toBe(true);
});
it.each([["ليس نفس المستفيد","rejected"],["لاحقًا","deferred"]])("%s saves only the decision, not a link",async(label,decision)=>{
  mocks.dismiss.mockResolvedValue({ok:true});const {onChange}=setup();fireEvent.click(screen.getByText(label));
  await waitFor(()=>expect(onChange).toHaveBeenCalledWith([]));expect(mocks.approve).not.toHaveBeenCalled();
  expect(mocks.dismiss).toHaveBeenCalledWith({data:{card:"0002",fingerprint:review.fingerprint,decision}});
});
it("keeps the review open when the atomic operation fails",async()=>{
  mocks.approve.mockRejectedValue(new Error("Review changed"));const {onChange}=setup();fireEvent.click(screen.getByText("نعم، نفس المستفيد"));
  await waitFor(()=>expect(screen.getByRole("alert").textContent).toBe("Review changed"));expect(onChange).not.toHaveBeenCalled();
});
