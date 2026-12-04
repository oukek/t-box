export const momentsPublicEntry = {
  appId: 'moments',
  frameFeatures: ['web-share'] as const,
  resolve(hash: string, api: string) {
    if (!hash.startsWith('#moment-share=')) {
      return undefined
    }
    return {
      hash: '#moment-share=',
      component: () => import('./SharedReader.vue'),
      props: { initial: hash.slice('#moment-share='.length), api },
    }
  },
}
