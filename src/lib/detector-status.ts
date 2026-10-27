// DETR is no longer listed in the Workers AI catalog but still serves. Keep it
// behind the admission guards; flip `available` to disable detection and let
// the PPE view evaluate whole frames instead.
export const DETECTOR_STATUS = {
	available: true,
	model: '@cf/facebook/detr-resnet-50',
	reason: 'legacy_model',
	message: 'DETR is no longer listed in the Workers AI model catalog. Detection stays available behind the demo guards; if it stops responding, PPE evaluates the whole frame instead.',
};
