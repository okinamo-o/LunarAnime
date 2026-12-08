import { useState, useEffect, useCallback } from 'react'
import Hero from '../components/Hero'
import MovieCarousel from '../components/MovieCarousel'
import AdSlot from '../components/AdSlot'
import ADS_CONFIG from '../config/ads'
import { getTrending, getPopular, getLatestEpisodes } from '../api/animeClient'
import { getWatchlist, removeFromWatchlist } from '../api/backend'
import { useAuth } from '../context/AuthContext'
import useSEO from '../hooks/useSEO'
import './Home.css'

export default function Home() {
  const { user } = useAuth()
  useSEO({ 
    title: 'الرئيسية', 
    description: 'LunarAnime - استمتع بمشاهدة أحدث حلقات الأنمي المترجم بجودة عالية وسيرفرات سريعة.' 
  })
  const [trending, setTrending] = useState([])
  const [popular, setPopular] = useState([])
  const [latestEpisodes, setLatestEpisodes] = useState([])
  const [continueWatching, setContinueWatching] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const [trendData, popData, latestData] = await Promise.all([
        getTrending(),
        getPopular(),
        getLatestEpisodes()
      ])
      const actualTrend = trendData?.results || trendData;
      const actualPop = popData?.results || popData;
      const actualLatest = latestData?.results || latestData;

      setTrending(Array.isArray(actualTrend) ? actualTrend : [])
      setPopular(Array.isArray(actualPop) ? actualPop : [])
      setLatestEpisodes(Array.isArray(actualLatest) ? actualLatest : [])

      if (user) {
        try {
          const wl = await getWatchlist()
          const ongoing = wl.filter(i => i.watchedEpisodesList && i.watchedEpisodesList.length > 0 && !i.watched)
            .map(i => ({
                 ...i,
                 id: i.animeId,
                 poster_path: i.posterPath,
                 media_type: 'anime'
            }))
            .reverse()
          setContinueWatching(ongoing)
        } catch (wlErr) {
          console.warn('Watchlist unavailable:', wlErr.message)
        }
      } else {
        setContinueWatching([])
      }
    } catch (err) {
      console.error('Failed to load home data:', err)
      setError(err.message || 'فشل في تحميل البيانات')
    } finally {
      setLoading(false)
    }
  }, [user])

  useEffect(() => {
    load()
  }, [load])

  const handleRemoveHome = useCallback(async (id) => {
    try {
      await removeFromWatchlist(id, true)
      setContinueWatching(prev => prev.filter(i => i.id !== id))
    } catch (err) {
      console.error('Failed to remove from history:', err)
    }
  }, [])

  const showAds = ADS_CONFIG.ENABLED && ADS_CONFIG.placements.homeBanners

  return (
    <div className="home-page page-enter">
      {loading ? (
        <div className="container" style={{ padding: '2rem 0' }}>
           <div className="skeleton" style={{ height: '450px', borderRadius: '15px', marginBottom: '3rem' }} />
           <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '2rem' }}>
              {[1,2,3,4,5,6].map(i => (
                <div key={i} className="skeleton" style={{ aspectRatio: '2/3', borderRadius: '12px' }} />
              ))}
           </div>
        </div>
      ) : error ? (
        <div className="container" style={{ padding: '100px 24px', textAlign: 'center' }}>
          <h2 style={{ marginBottom: '16px', color: 'var(--accent-primary)' }}>حدث خطأ</h2>
          <p style={{ color: 'var(--text-muted)', marginBottom: '24px' }}>{error}</p>
          <button className="btn-primary" onClick={load}>🔄 أعد المحاولة</button>
        </div>
      ) : (
        <>
          <Hero items={trending} />
          <div className="home-page__carousels">
            {continueWatching.length > 0 && (
              <MovieCarousel
                title="🍿 متابعة المشاهدة"
                items={continueWatching}
                loading={loading}
                onRemove={handleRemoveHome}
              />
            )}
            <MovieCarousel
              title="⚡ آخر الحلقات المضافة"
              items={latestEpisodes}
              loading={loading}
            />
            <MovieCarousel
              title="🔥 الترند هذا الأسبوع"
              items={trending}
              loading={loading}
            />

            {showAds && <AdSlot type="banner" />}

            <MovieCarousel
              title="🎬 الأنمي الأكثر شعبية"
              items={popular}
              loading={loading}
            />

            {showAds && <AdSlot type="banner" />}
          </div>
        </>
      )}
    </div>
  )
}
