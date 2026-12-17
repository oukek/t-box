// Local forms still need submit events. CSP blocks native submission.
export const APPLICATION_FRAME_SANDBOX = 'allow-scripts allow-forms allow-downloads'
export const LOCAL_FRAME_SANDBOX = APPLICATION_FRAME_SANDBOX + ' allow-same-origin'
