import { describe, expect, it } from 'vitest'
import { toShownWebNotices } from '../src/renderer/src/home-web/bridge'

describe('light home (/ home-web.html) notice formatting', () => {
  it('filters active promos for today and maps uploaded image and YouTube thumbnails', () => {
    const raw = {
      version: 1,
      popups: [
        {
          id: 'p1',
          enabled: true,
          title: '공지',
          body: '내용',
          mediaType: 'none',
          mediaUrl: '',
          linkUrl: '',
          linkLabel: '',
          placements: ['app'],
          startsAt: '',
          endsAt: '',
        },
      ],
      promos: [
        {
          id: 'promo-img',
          enabled: true,
          title: '이미지 홍보',
          text: '설명',
          mediaType: 'image',
          mediaUrl: '/__web/popup-media/11111111-1111-1111-1111-111111111111.png',
          linkUrl: 'https://classddok.com',
          linkLabel: '바로가기',
          startsAt: '2026-01-01',
          endsAt: '2026-12-31',
        },
        {
          id: 'promo-yt',
          enabled: true,
          title: '유튜브 홍보',
          text: '영상 설명',
          mediaType: 'youtube',
          mediaUrl: 'https://youtu.be/1wl_L17E8R4',
          linkUrl: '',
          linkLabel: '',
          startsAt: '',
          endsAt: '',
        },
        {
          id: 'promo-expired',
          enabled: true,
          title: '지난 홍보',
          text: '만료',
          mediaType: 'none',
          mediaUrl: '',
          linkUrl: '',
          linkLabel: '',
          startsAt: '2025-01-01',
          endsAt: '2025-12-31',
        },
      ],
    }

    const shown = toShownWebNotices(raw, '2026-12-09')
    expect(shown.popups).toEqual([])
    expect(shown.promos).toHaveLength(2)
    expect(shown.promos[0]).toMatchObject({
      id: 'promo-img',
      imageSrc: '/__web/popup-media/11111111-1111-1111-1111-111111111111.png',
      youtubeId: null,
    })
    expect(shown.promos[1]).toMatchObject({
      id: 'promo-yt',
      imageSrc: 'https://i.ytimg.com/vi/1wl_L17E8R4/hqdefault.jpg',
      youtubeId: '1wl_L17E8R4',
    })
  })

  it('returns empty notices on invalid input', () => {
    expect(toShownWebNotices(null)).toEqual({ popups: [], promos: [] })
    expect(toShownWebNotices({ version: 99 })).toEqual({ popups: [], promos: [] })
  })
})
