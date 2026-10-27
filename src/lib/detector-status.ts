// 2026-10-08: catalog/docs omit DETR, but ONE authorized synthetic 32x32 PNG
// binding call on pgx succeeded (array, zero detections). Preserve the legacy
// model with admission guards. This verifies serving, not detection quality.
export const DETECTOR_STATUS = {
	available: true,
	model: '@cf/facebook/detr-resnet-50',
	reason: 'legacy_binding_verified',
	message: 'Legacy DETR served one bounded synthetic availability probe on this account despite its missing catalog/docs entry. Live detection remains guarded; this is not a detection-quality or PPE-inference validation.',
};
