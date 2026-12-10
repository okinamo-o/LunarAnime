import { useState, useEffect, useRef } from 'react'
import { useParams, useSearchParams, Link } from 'react-router-dom'
import { getDetails, getLauncherStream, getSeasonEpisodes, isSafeHttpUrl } from '../api/animeClient'
import { updateWatchProgress, getWatchlist } from '../api/backend'
import { useAuth } from '../context/AuthContext'
import EpisodeBrowser from '../components/EpisodeBrowser'
import AdSlot from '../components/AdSlot'
import ADS_CONFIG from '../config/ads'
import useSEO from '../hooks/useSEO'
import './Watch.css'

function safeDecode(str) {
  try {
    return decodeURIComponent(String(str || ''))
  } catch {
    return String(str || '')
  }
}

export default function Watch() {
  const { id } = useParams()
  const type = 'anime'
  const { user } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const [details, setDetails] = useState(null)
  const [streamData, setStreamData] = useState(null)
  const [launcherLoading, setLauncherLoading] = useState(false)
  const [launcherError, setLauncherError] = useState('')
  const [watchedEpisodes, setWatchedEpisodes] = useState([])
  const [activeServer, setActiveServer] = useState(0)
  const [retryTrigger, setRetryTrigger] = useState(0)
  const [loadingMoreEps, setLoadingMoreEps] = useState(false)

  const isInitialLoad = useRef(true)

  const [season, setSeason] = useState(parseInt(searchParams.get('s'), 10) || 1)
  const [episode, setEpisode] = useState(parseFloat(searchParams.get('e')) || 1)
  const [loading, setLoading] = useState(true)

  useSEO({
    title: details
      ? (details.isMovie ? `${details.title || details.name}` : `${details.title || details.name} - حلقة ${episode}`)
      : 'مشاهدة الأنمي',
    description: `شاهد ${details?.title || 'الحلقة'} بجودة عالية على LunarAnime.`
  })

  useEffect(() => {
    setLoading(true)
    setStreamData(null)
    setLauncherError('')

    const loadDetails = async () => {
      try {
        const data = await getDetails(type, id)
        setDetails(data)

        const hasUrlSeason = Boolean(searchParams.get('s'))
        const hasUrlEpisode = Boolean(searchParams.get('e'))
        const canonicalId = safeDecode(data?.id || id)

        // Always load watchedEpisodes when logged in
        let matchedItem = null
        if (user) {
          try {
            const watchlist = await getWatchlist()
            matchedItem = watchlist.find(i =>
              safeDecode(i.animeId) === canonicalId || safeDecode(i.animeId) === safeDecode(id)
            )
            if (matchedItem?.watchedEpisodesList) {
              setWatchedEpisodes(matchedItem.watchedEpisodesList)
            }
          } catch (pErr) {
            console.warn('Failed to load progress:', pErr)
          }
        }

        // Determine initial season/episode if not explicitly given in URL
        if (!hasUrlSeason && !hasUrlEpisode) {
          if (data?.requestedEpisode) {
            setSeason(1)
            setEpisode(data.requestedEpisode)
          } else if (matchedItem?.lastEpisode) {
            setSeason(matchedItem.lastSeason || 1)
            setEpisode(matchedItem.lastEpisode)
          } else {
            const firstEp = data?.seasons?.[0]?.episodes?.[0]?.episodeNumber
            setSeason(1)
            setEpisode(firstEp || 1)
          }
        }
      } catch (err) {
        console.error('Failed to load anime details:', err)
      } finally {
        setLoading(false)
        isInitialLoad.current = false
      }
    }
    loadDetails()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, id, user])

  const seasons = details?.seasons || []
  const currentSeasonIndex = Math.max(0, Math.min(season - 1, Math.max(0, seasons.length - 1)))
  const currentSeason = seasons[currentSeasonIndex] || { episodes: [] }

  useEffect(() => {
    if (loading || !details) return

    let cancelled = false
    const resolveLauncher = async () => {
      setLauncherLoading(true)
      setLauncherError('')

      try {
        const seasonObj = details?.seasons?.[currentSeasonIndex] || details?.seasons?.[0]
        const allEps = seasonObj?.episodes || []
        const epObj = allEps.find(e => e.episodeNumber === episode)
        const episodeSlug =
          epObj?.id ||
          (episode === details.requestedEpisode && details.requestedEpisodeSlug) ||
          (details.isMovie ? details.id : null) ||
          String(episode)

        const canonicalId = details.id || id
        const data = await getLauncherStream(type, canonicalId, season, episodeSlug)
        if (cancelled) return
        setStreamData(data)
        setActiveServer(0)
      } catch (err) {
        if (cancelled) return
        console.warn('Launcher failed:', err)
        setStreamData(null)
        setLauncherError('غير قادر على استخراج الحلقة. قد تكون غير متوفرة حاليا.')
      } finally {
        if (!cancelled) setLauncherLoading(false)
      }
    }

    resolveLauncher()
    return () => {
      cancelled = true
    }
  }, [loading, type, id, season, episode, details, currentSeasonIndex, retryTrigger])

  // Sync URL query params for season/episode
  useEffect(() => {
    if (loading || !details) return
    setSearchParams({ s: season, e: episode }, { replace: true })
  }, [season, episode, loading, details, setSearchParams])

  // Auto-save watch progress once the stream actually resolves (prevents unwatched/broken anime in Continue Watching)
  useEffect(() => {
    if (!user || !details || loading || !streamData) return

    const saveProgress = async () => {
      try {
        const metadata = {
          title: details.title || details.name,
          posterPath: details.poster,
          backdropPath: details.backdrop || details.poster,
          voteAverage: 0,
          releaseDate: details.releaseDate || ''
        }

        await updateWatchProgress(details.id || id, season, episode, metadata)

        setWatchedEpisodes(prev => {
          if (prev.includes(episode)) return prev
          return [...prev, episode]
        })
      } catch (err) {
        console.warn('Failed to save progress', err)
      }
    }

    const debounceTimer = setTimeout(() => {
      saveProgress()
    }, 1000)

    return () => clearTimeout(debounceTimer)
  }, [season, episode, id, user, details, loading, streamData])

  const safeServers = (streamData?.servers || []).filter(s => isSafeHttpUrl(s?.url))
  const activeStreamUrl = safeServers[activeServer]?.url || (isSafeHttpUrl(streamData?.masterUrl) ? streamData.masterUrl : '')

  const title = details?.title || details?.name || 'جاري التحميل...'
  const canonicalId = details?.id || id

  const currentEpIndex = currentSeason.episodes.findIndex(e => e.episodeNumber === episode)

  const handleNextEpisode = () => {
    if (!currentSeason.episodes.length) return
    if (currentEpIndex !== -1 && currentEpIndex < currentSeason.episodes.length - 1) {
      const nextEp = currentSeason.episodes[currentEpIndex + 1]
      setEpisode(nextEp.episodeNumber)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }

  const handlePrevEpisode = () => {
    if (!currentSeason.episodes.length) return
    if (currentEpIndex > 0) {
      const prevEp = currentSeason.episodes[currentEpIndex - 1]
      setEpisode(prevEp.episodeNumber)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }

  const handleSeasonChange = async (newSeasonNum) => {
    const idx = newSeasonNum - 1
    const targetSeason = seasons[idx]
    setSeason(newSeasonNum)

    if (targetSeason && targetSeason.episodes.length > 0) {
      setEpisode(targetSeason.episodes[0].episodeNumber)
      return
    }

    // Load season episodes on demand if empty
    if (targetSeason?.seasonUrl) {
      setLoadingMoreEps(true)
      try {
        const res = await getSeasonEpisodes(targetSeason.seasonUrl, targetSeason.nextEppPage || 1)
        const loadedEps = res.episodes || []
        setDetails(prev => {
          if (!prev) return prev
          const updatedSeasons = prev.seasons.map((s, i) =>
            i === idx
              ? { ...s, episodes: loadedEps, hasMoreEpisodes: res.hasMoreEpisodes, nextEppPage: res.nextEppPage }
              : s
          )
          return { ...prev, seasons: updatedSeasons }
        })
        if (loadedEps.length > 0) {
          setEpisode(loadedEps[0].episodeNumber)
        }
      } catch (err) {
        console.error('Failed to load season episodes:', err)
      } finally {
        setLoadingMoreEps(false)
      }
    }
  }

  const handleLoadMoreEpisodes = async () => {
    if (!currentSeason.seasonUrl || !currentSeason.nextEppPage || loadingMoreEps) return
    setLoadingMoreEps(true)
    try {
      const res = await getSeasonEpisodes(currentSeason.seasonUrl, currentSeason.nextEppPage)
      setDetails(prev => {
        if (!prev) return prev
        const updatedSeasons = prev.seasons.map((s, i) => {
          if (i !== currentSeasonIndex) return s
          const seen = new Set(s.episodes.map(e => e.id))
          const merged = [...s.episodes]
          for (const ep of (res.episodes || [])) {
            if (!seen.has(ep.id)) {
              seen.add(ep.id)
              merged.push(ep)
            }
          }
          merged.sort((a, b) => a.episodeNumber - b.episodeNumber)
          return {
            ...s,
            episodes: merged,
            hasMoreEpisodes: res.hasMoreEpisodes,
            nextEppPage: res.nextEppPage,
          }
        })
        return { ...prev, seasons: updatedSeasons }
      })
    } catch (err) {
      console.error('Failed to load more episodes:', err)
    } finally {
      setLoadingMoreEps(false)
    }
  }

  return (
    <div className="watch-page">
      {/* Info Bar */}
      <div className="watch-page__topbar glass-heavy" style={{ flexDirection: 'row-reverse' }}>
        <div className="watch-page__back" style={{ gap: '0.8rem', flexDirection: 'row-reverse' }}>
          <span className="watch-page__title-text">{title}</span>
          <span className="watch-page__ep-label">
            {details?.isMovie ? 'فيلم' : `الحلقة ${episode}`}
          </span>
        </div>
        <Link
          to={`/anime/${encodeURIComponent(canonicalId)}`}
          className="btn-secondary"
          style={{ fontSize: '0.8rem', padding: '6px 14px', whiteSpace: 'nowrap' }}
        >
          صفحة الأنمي
        </Link>
      </div>

      {launcherError && (
        <div className="watch-page__launcher-notice" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{launcherError}</span>
          <button className="btn-primary" onClick={() => setRetryTrigger(prev => prev + 1)} style={{ padding: '4px 12px', fontSize: '0.8rem' }}>🔄 إعادة المحاولة</button>
        </div>
      )}

      {/* Player */}
      <div className="watch-page__player-wrapper">
        {loading || launcherLoading ? (
          <div className="watch-page__loading">
            <div className="watch-page__loader" />
            <p>{loading ? 'جاري التحميل...' : 'جاري استخراج السيرفرات القوية...'}</p>
          </div>
        ) : activeStreamUrl ? (
          <>
            <iframe
              key={activeStreamUrl}
              src={activeStreamUrl}
              className="watch-page__player"
              allow="autoplay; encrypted-media; fullscreen"
              referrerPolicy="no-referrer"
              style={{ border: 0 }}
              title={`مشاهدة ${title}`}
            />
            {/* Server Switching Buttons */}
            {safeServers.length > 1 && (
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'center', marginTop: '1rem', padding: '0 1rem' }}>
                {safeServers.map((srv, i) => (
                  <button
                    key={srv.url || i}
                    className={i === activeServer ? 'btn-primary' : 'btn-secondary'}
                    onClick={() => setActiveServer(i)}
                    style={{ fontSize: '0.8rem', padding: '6px 16px', textTransform: 'capitalize' }}
                  >
                    {srv.name} {srv.quality && `| ${srv.quality}`}
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="watch-page__player glass" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '2rem' }}>
            <h3 style={{ marginBottom: '1rem' }}>الأنمي غير متاح</h3>
            <p style={{ color: '#a0a0a5' }}>لم نتمكن من العثور على الحلقة في سيرفراتنا.</p>
          </div>
        )}
      </div>

      {ADS_CONFIG.ENABLED && ADS_CONFIG.placements.watchBanner && (
        <AdSlot type="banner" />
      )}

      {/* Seasons & Episode Browser */}
      {(seasons.length > 1 || currentSeason.episodes.length > 0) && !details?.isMovie && (
        <div className="watch-page__episodes glass-heavy">
          {seasons.length > 1 && (
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1.25rem', direction: 'rtl' }}>
              {seasons.map((s) => (
                <button
                  key={s.seasonNumber}
                  className={s.seasonNumber === season ? 'btn-primary' : 'btn-secondary'}
                  onClick={() => handleSeasonChange(s.seasonNumber)}
                  style={{ fontSize: '0.82rem', padding: '6px 14px' }}
                >
                  {s.seasonTitle || `الموسم ${s.seasonNumber}`}
                </button>
              ))}
            </div>
          )}

          <div className="watch-page__episodes-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
            <h3 style={{ margin: 0, fontSize: '1.2rem' }}>قائمة الحلقات</h3>
            <div className="watch-page__ep-nav" style={{ display: 'flex', gap: '0.8rem' }}>
              <button className="btn-secondary" onClick={handlePrevEpisode} disabled={currentEpIndex <= 0}>
                السابق
              </button>
              <button className="btn-primary" onClick={handleNextEpisode} disabled={currentEpIndex === -1 || currentEpIndex >= currentSeason.episodes.length - 1}>
                التالي
              </button>
            </div>
          </div>

          <EpisodeBrowser
            episodes={currentSeason.episodes}
            currentEpisode={episode}
            watchedEpisodes={watchedEpisodes}
            onSelect={(ep) => {
              setEpisode(ep)
              window.scrollTo({ top: 0, behavior: 'smooth' })
            }}
          />

          {currentSeason.hasMoreEpisodes && (
            <div style={{ textAlign: 'center', marginTop: '1.25rem' }}>
              <button
                className="btn-secondary"
                onClick={handleLoadMoreEpisodes}
                disabled={loadingMoreEps}
                style={{ padding: '8px 24px', fontSize: '0.85rem' }}
              >
                {loadingMoreEps ? 'جاري التحميل...' : 'تحميل المزيد من الحلقات'}
              </button>
            </div>
          )}

          {/* Download Section */}
          {safeServers.length > 0 && (
            <div className="watch-page__downloads" style={{ marginTop: '2rem', padding: '1.5rem', borderTop: '1px solid rgba(255,255,255,0.1)' }}>
              <h4 style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                📥 روابط التحميل المباشرة
              </h4>
              <div style={{ display: 'flex', gap: '0.8rem', flexWrap: 'wrap' }}>
                {safeServers.map((srv, i) => (
                  <a
                    key={srv.url || i}
                    href={srv.url.replace('/embed-', '/').replace('.html', '').replace('/e/', '/d/')}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-secondary"
                    style={{ fontSize: '0.8rem', padding: '8px 20px', textTransform: 'capitalize' }}
                  >
                    📥 {srv.name} {srv.quality && `| ${srv.quality}`}
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
