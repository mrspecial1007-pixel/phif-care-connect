import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getPatientCare, mutatePatientCare } from "./patient-care.functions";

export function usePatientCare(patientId: string, pharmacyId: string) {
  return useQuery({ queryKey: ["patient_care", pharmacyId, patientId], enabled: !!patientId && !!pharmacyId,
    queryFn: () => getPatientCare({ data: { patient_id: patientId } }) });
}
export function usePatientCareMutation() {
  const client = useQueryClient();
  return useMutation({ mutationFn: (data: { patient_id: string; id: string; version: number; operation: "save" | "remove"; kind: "treatment" | "external"; values?: unknown }) => mutatePatientCare({ data }),
    onSuccess: async () => {
      await Promise.all(["patient_care", "patient", "patient_detail", "patient_history", "patient_timeline",
        "patient_due_tracks", "patient_status", "patient_phif_medication_profile"].map(key => client.invalidateQueries({ queryKey: [key] })));
    } });
}
