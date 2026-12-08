import { useState, useEffect } from 'react'
import { useParams, useNavigate, Link } from 'react-router-dom'
import { Play, Plus, Check, ChevronDown, ChevronUp } from 'lucide-react'
import { getDetails, getImageUrl, getSeasonEpisodes, handleImageError, FALLBACK_POSTER } from '../api/animeClient'
import { addToWatchlist, removeFromWatchlist, getWatchlist } from '../api/backend'
import { useAuth } from '../context/AuthContext'
import AdSlot from '../components/AdSlot'
import EpisodeBrowser from '../components/EpisodeBrowser'
import ADS_CONFIG from '../config/ads'
import useSEO from '../hooks/useSEO'
import './MovieDetails.css'

function safeDecode(str) {
  try {
    return decodeURIComponent(String(str || ''))
  } catch {
    return String(str || '')
  }
}

export default function MovieDetails() {
  const { id } = useParams()
  const mediaType = 'anime'
  const { user } = useAuth()
  const navigate = useNavigate()

  const [details, setDetails] = useState(null)
  const [loading, setLoading] = useState(true)
  const [inWatchlist, setInWatchlist] = useState(false)
  const [watchedEpisodes, setWatchedEpisodes] = useState([])
  const [overviewExpanded, setOverviewExpanded] = useState(false)
  const [selectedSeason, setSelectedSeason] = useState(1)
  const [loadingMoreEps, setLoadingMoreEps] = useState(false)

  useSEO({
    title: details?.title || details?.name || 'تفاصيل الأنمي',
    description: details?.overview?.slice(0, 160)
  })

  useEffect(() => {
    window.scrollTo(0, 0)
    setSelectedSeason(1)
    const load = async () => {
      setLoading(true)
      try {
        const data = await getDetails(mediaType, id)
        setDetails(data)

        if (user) {
          try {
            const wl = await getWatchlist()
            const targetId = safeDecode(data?.id || id)
            const matched = wl.find(i =>
              safeDecode(i.animeId) === targetId || safeDecode(i.animeId) === safeDecode(id)
            )
            setInWatchlist(Boolean(matched && matched.isSaved !== false))
            setWatchedEpisodes(matched?.watchedEpisodesList || [])
          } catch (e) {
            console.warn('Could not load watchlist status', e)
          }
        }
      } catch (err) {
        console.error('Failed to load details:', err)
      } finally {
        setLoading(false)
      }
    }
    load()
  }, [id, mediaType, user])

  const handleWatchlistToggle = async () => {
    if (!user || !details) return
    const targetId = details.id || id
    try {
      if (inWatchlist) {
        await removeFromWatchlist(targetId)
        setInWatchlist(false)
      } else {
        await addToWatchlist({
          animeId: targetId,
          mediaType: 'anime',
          title: details.title || details.name,
          posterPath: details.poster,
          backdropPath: details.backdrop || details.poster,
          voteAverage: 0,
          releaseDate: details.releaseDate || ''
        })
        setInWatchlist(true)
      }
    } catch (err) {
      console.error('Watchlist error:', err)
    }
  }

  const handleSeasonSelect = async (seasonNum) => {
    setSelectedSeason(seasonNum)
    const idx = seasonNum - 1
    const targetSeason = details?.seasons?.[idx]
    if (targetSeason && targetSeason.episodes.length === 0 && targetSeason.seasonUrl) {
      setLoadingMoreEps(true)
      try {
        const res = await getSeasonEpisodes(targetSeason.seasonUrl, targetSeason.nextEppPage || 1)
        setDetails(prev => {
          if (!prev) return prev
          const updated = prev.seasons.map((s, i) =>
            i === idx ? { ...s, episodes: res.episodes || [], hasMoreEpisodes: res.hasMoreEpisodes, nextEppPage: res.nextEppPage } : s
          )
          return { ...prev, seasons: updated }
        })
      } catch (err) {
        console.error('Failed to load season:', err)
      } finally {
        setLoadingMoreEps(false)
      }
    }
  }

  const handleLoadMoreEpisodes = async () => {
    const idx = selectedSeason - 1
    const currentSeason = details?.seasons?.[idx]
    if (!currentSeason?.seasonUrl || !currentSeason?.nextEppPage || loadingMoreEps) return
    setLoadingMoreEps(true)
    try {
      const res = await getSeasonEpisodes(currentSeason.seasonUrl, currentSeason.nextEppPage)
      setDetails(prev => {
        if (!prev) return prev
        const updated = prev.seasons.map((s, i) => {
          if (i !== idx) return s
          const seen = new Set(s.episodes.map(e => e.id))
          const merged = [...s.episodes]
          for (const ep of (res.episodes || [])) {
            if (!seen.has(ep.id)) {
              seen.add(ep.id)
              merged.push(ep)
            }
          }
          merged.sort((a, b) => a.episodeNumber - b.episodeNumber)
          return { ...s, episodes: merged, hasMoreEpisodes: res.hasMoreEpisodes, nextEppPage: res.nextEppPage }
        })
        return { ...prev, seasons: updated }
      })
    } catch (err) {
      console.error('Failed to load more episodes:', err)
    } finally {
      setLoadingMoreEps(false)
    }
  }

  if (loading) {
    return (
      <div className="details-page details-page--loading">
        <div className="details-page__hero-skeleton skeleton" />
        <div className="container">
          <div className="skeleton" style={{ width: '60%', height: 40, marginBottom: 20 }} />
          <div className="skeleton" style={{ width: '100%', height: 120 }} />
        </div>
      </div>
    )
  }

  if (!details) return <div className="container" style={{ padding: '100px 24px', textAlign: 'right' }}>لم يتم العثور على الأنمي.</div>

  const canonicalId = details.id || id
  const title = details.title || details.name
  const overview = details.overview || 'لا توجد قصة متاحة.'
  const isLongOverview = overview.length > 300
  const seasons = details.seasons || []
  const activeSeasonIdx = Math.max(0, Math.min(selectedSeason - 1, Math.max(0, seasons.length - 1)))
  const currentSeason = seasons[activeSeasonIdx] || { episodes: [] }
  const episodes = currentSeason.episodes || []
  const backdropSrc = getImageUrl(details.backdrop || details.poster)

  return (
    <div className="details-page page-enter">
      {/* Hero Backdrop */}
      <div className="details-page__hero">
        {backdropSrc === FALLBACK_POSTER ? (
          <div className="details-page__backdrop" style={{ background: 'linear-gradient(45deg, #1A1A29 0%, #0D0D14 100%)' }} />
        ) : (
          <img
            src={backdropSrc}
            alt={title}
            className="details-page__backdrop"
            style={{ objectPosition: 'top center' }}
            onError={handleImageError}
          />
        )}
        <div className="details-page__hero-gradient" />
        <div className="details-page__hero-gradient-left" />
      </div>

      <div className="details-page__body container" style={{ direction: 'rtl' }}>
        <div className="details-page__main" style={{ flexDirection: 'row-reverse' }}>
          {/* Poster */}
          <div className="details-page__poster-col">
            <img
              src={getImageUrl(details.poster)}
              alt={title}
              className="details-page__poster"
              onError={handleImageError}
            />
          </div>

          {/* Info */}
          <div className="details-page__info-col" style={{ textAlign: 'right' }}>
            <h1 className="details-page__title">{title}</h1>

            <div className="details-page__meta" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
              {details.animeType && <span className="badge badge--accent">{details.animeType}</span>}
              {details.year && <span className="badge">{details.year}</span>}
              {details.status && <span className="badge">{details.status}</span>}
              {details.studio && <span className="badge">{details.studio}</span>}
              {details.genres && details.genres.map((g, i) => (
                <Link
                  key={i}
                  to={`/search?genre=${encodeURIComponent((typeof g === 'string' ? g : g.name).replace(/\s+/g, '-'))}`}
                  className="badge"
                  style={{ textDecoration: 'none' }}
                >
                  {typeof g === 'string' ? g : g.name}
                </Link>
              ))}
            </div>

            {/* Overview */}
            <div className="details-page__overview-wrapper">
              <p className={`details-page__overview ${!overviewExpanded && isLongOverview ? 'collapsed' : ''}`}>
                {overview}
              </p>
              {isLongOverview && (
                <button
                  className="details-page__read-more"
                  onClick={() => setOverviewExpanded(!overviewExpanded)}
                >
                  {overviewExpanded ? <><ChevronUp size={14} /> أقل</> : <><ChevronDown size={14} /> اقرأ المزيد</>}
                </button>
              )}
            </div>

            {/* Actions */}
            <div className="details-page__actions" style={{ justifyContent: 'flex-start', gap: '12px' }}>
              <Link
                to={`/watch/anime/${encodeURIComponent(canonicalId)}${details.requestedEpisode ? `?s=1&e=${details.requestedEpisode}` : ''}`}
                className="btn-primary"
                style={{ flexDirection: 'row-reverse', gap: '8px' }}
              >
                شاهد الآن <Play size={18} fill="white" />
              </Link>
              {user && (
                <button
                  className={`btn-secondary ${inWatchlist ? 'btn-secondary--active' : ''}`}
                  onClick={handleWatchlistToggle}
                >
                  {inWatchlist ? <><Check size={16} /> في القائمة</> : <><Plus size={16} /> أضف للقائمة</>}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Seasons & Episodes Browser */}
        {(seasons.length > 1 || episodes.length > 0) && !details.isMovie && (
          <div className="details-page__seasons" style={{ textAlign: 'right' }}>
            {seasons.length > 1 && (
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                {seasons.map((s) => (
                  <button
                    key={s.seasonNumber}
                    className={s.seasonNumber === selectedSeason ? 'btn-primary' : 'btn-secondary'}
                    onClick={() => handleSeasonSelect(s.seasonNumber)}
                    style={{ fontSize: '0.85rem', padding: '6px 16px' }}
                  >
                    {s.seasonTitle || `الموسم ${s.seasonNumber}`}
                  </button>
                ))}
              </div>
            )}

            {episodes.length > 0 && (
              <EpisodeBrowser
                episodes={episodes}
                currentEpisode={selectedSeason === 1 ? (details.requestedEpisode || 0) : 0}
                watchedEpisodes={watchedEpisodes}
                onSelect={(epNum) => navigate(`/watch/anime/${encodeURIComponent(canonicalId)}?s=${selectedSeason}&e=${epNum}`)}
              />
            )}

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
          </div>
        )}

        {/* Ad Slot */}
        {ADS_CONFIG.ENABLED && ADS_CONFIG.placements.detailsSidebar && (
          <AdSlot type="rectangle" />
        )}
      </div>
    </div>
  )
}
