import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './App.css'

type MediaKind = 'video' | 'image'

type MediaItem = {
  id: string
  kind: MediaKind
  name: string
  url: string
  x: number
  y: number
  width: number
  height: number
  aspectRatio: number
  z: number
  playing: boolean
  duration: number
  currentTime: number
}

type DragState =
  | {
      mode: 'move'
      id: string
      startClientX: number
      startClientY: number
      startX: number
      startY: number
    }
  | {
      mode: 'resize'
      id: string
      handle: ResizeHandle
      startClientX: number
      startClientY: number
      startX: number
      startY: number
      startWidth: number
      startHeight: number
      aspectRatio: number
    }
  | {
      mode: 'pan'
      startClientX: number
      startClientY: number
      startCameraX: number
      startCameraY: number
    }

type ResizeHandle = 'n' | 'e' | 's' | 'w' | 'ne' | 'se' | 'sw' | 'nw'

const resizeHandles: ResizeHandle[] = ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw']

const MIN_WIDTH = 160
const MIN_HEIGHT = 96
const GRID_SIZE = 80

type Camera = {
  x: number
  y: number
}

type ViewportSize = {
  width: number
  height: number
}

const createId = () => {
  if ('randomUUID' in crypto) {
    return crypto.randomUUID()
  }

  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

const clamp = (value: number, min: number, max: number) => {
  return Math.min(Math.max(value, min), max)
}

const getWorkspaceSize = (): ViewportSize => {
  if (typeof window === 'undefined') {
    return { width: 1280, height: 720 }
  }

  return {
    width: window.innerWidth,
    height: Math.max(320, window.innerHeight - 54),
  }
}

const formatTime = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '0:00'
  }

  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

const normalizeLayerOrder = (itemsToSort: MediaItem[]) => {
  return [...itemsToSort]
    .sort((a, b) => a.z - b.z)
    .map((item, index) => ({ ...item, z: index + 1 }))
}

const moveLayer = (
  itemsToMove: MediaItem[],
  id: string,
  target: 'front' | 'back' | 'forward' | 'backward',
) => {
  const ordered = normalizeLayerOrder(itemsToMove)
  const from = ordered.findIndex((item) => item.id === id)

  if (from === -1) {
    return itemsToMove
  }

  const [item] = ordered.splice(from, 1)
  const to =
    target === 'front'
      ? ordered.length
      : target === 'back'
        ? 0
        : target === 'forward'
          ? Math.min(from + 1, ordered.length)
          : Math.max(from - 1, 0)

  ordered.splice(to, 0, item)
  return ordered.map((current, index) => ({ ...current, z: index + 1 }))
}

function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const videoRefs = useRef(new Map<string, HTMLVideoElement>())
  const imageRefs = useRef(new Map<string, HTMLImageElement>())
  const objectUrls = useRef(new Set<string>())
  const dragRef = useRef<DragState | null>(null)
  const [items, setItems] = useState<MediaItem[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [clipboardItem, setClipboardItem] = useState<MediaItem | null>(null)
  const [viewScale, setViewScale] = useState(1)
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0 })
  const [viewportSize, setViewportSize] = useState<ViewportSize>(getWorkspaceSize)
  const [isPanning, setIsPanning] = useState(false)
  const [contextMenu, setContextMenu] = useState<{
    id: string
    x: number
    y: number
  } | null>(null)

  const sortedItems = useMemo(() => {
    return [...items].sort((a, b) => a.z - b.z)
  }, [items])

  const worldToScreen = useCallback(
    (x: number, y: number) => ({
      x: (x - camera.x) * viewScale,
      y: (y - camera.y) * viewScale,
    }),
    [camera, viewScale],
  )

  const screenToWorld = useCallback(
    (x: number, y: number) => ({
      x: x / viewScale + camera.x,
      y: y / viewScale + camera.y,
    }),
    [camera, viewScale],
  )

  const visibleItems = useMemo(
    () =>
      sortedItems.map((item) => ({
        item,
        screen: {
          x: (item.x - camera.x) * viewScale,
          y: (item.y - camera.y) * viewScale,
        },
      })),
    [camera, sortedItems, viewScale],
  )

  const updateItem = useCallback(
    (id: string, updater: (item: MediaItem) => MediaItem) => {
      setItems((current) =>
        current.map((item) => (item.id === id ? updater(item) : item)),
      )
    },
    [],
  )

  const getNextZ = useCallback(() => {
    return items.reduce((max, item) => Math.max(max, item.z), 0) + 1
  }, [items])

  const addFiles = (files: FileList | File[]) => {
    const mediaFiles = Array.from(files).filter(
      (file) => file.type.startsWith('video/') || file.type.startsWith('image/'),
    )

    if (mediaFiles.length === 0) {
      return
    }

    const baseZ = items.reduce((max, item) => Math.max(max, item.z), 0)
    const center = screenToWorld(viewportSize.width / 2, viewportSize.height / 2)
    const newItems: MediaItem[] = mediaFiles.map((file, index) => {
      const url = URL.createObjectURL(file)
      objectUrls.current.add(url)
      const width = file.type.startsWith('video/') ? 360 : 300
      const height = file.type.startsWith('video/') ? 210 : 200

      return {
        id: createId(),
        kind: file.type.startsWith('video/') ? 'video' : 'image',
        name: file.name,
        url,
        x: center.x - width / 2 + index * 36,
        y: center.y - height / 2 + index * 32,
        width,
        height,
        aspectRatio: width / height,
        z: baseZ + index + 1,
        playing: file.type.startsWith('video/'),
        duration: 0,
        currentTime: 0,
      }
    })

    setItems((current) => [...current, ...newItems])
    setSelectedId(newItems.at(-1)?.id ?? null)
  }

  const bringToFront = (id: string) => {
    setItems((current) => moveLayer(current, id, 'front'))
    setContextMenu(null)
  }

  const sendToBack = (id: string) => {
    setItems((current) => moveLayer(current, id, 'back'))
    setContextMenu(null)
  }

  const moveForward = (id: string) => {
    setItems((current) => moveLayer(current, id, 'forward'))
    setContextMenu(null)
  }

  const moveBackward = (id: string) => {
    setItems((current) => moveLayer(current, id, 'backward'))
    setContextMenu(null)
  }

  const createItemCopy = useCallback(
    (item: MediaItem): MediaItem => ({
      ...item,
      id: createId(),
      name: `${item.name} copy`,
      x: item.x + 36,
      y: item.y + 36,
      z: getNextZ(),
      playing: item.kind === 'video' ? item.playing : false,
      currentTime: 0,
    }),
    [getNextZ],
  )

  const duplicateItem = (id: string) => {
    const item = items.find((candidate) => candidate.id === id)
    if (!item) {
      return
    }

    const copy = createItemCopy(item)

    setItems((current) => [...current, copy])
    setSelectedId(copy.id)
    setContextMenu(null)
  }

  const deleteItem = (id: string) => {
    setItems((current) => current.filter((item) => item.id !== id))
    setSelectedId((current) => (current === id ? null : current))
    setContextMenu(null)
  }

  const togglePlayback = (id: string) => {
    updateItem(id, (item) => ({ ...item, playing: !item.playing }))
  }

  const seekVideo = (id: string, value: number) => {
    const video = videoRefs.current.get(id)
    if (video) {
      video.currentTime = value
    }
    updateItem(id, (item) => ({ ...item, currentTime: value }))
  }

  const copySelectedItem = useCallback(() => {
    if (!selectedId) {
      return
    }

    const item = items.find((candidate) => candidate.id === selectedId)
    if (item) {
      setClipboardItem(item)
    }
  }, [items, selectedId])

  const pasteCopiedItem = useCallback(() => {
    if (!clipboardItem) {
      return
    }

    const copy = createItemCopy(clipboardItem)
    setItems((current) => [...current, copy])
    setSelectedId(copy.id)
  }, [clipboardItem, createItemCopy])

  const selectStackedItemAtPoint = (clientX: number, clientY: number) => {
    const world = screenToWorld(clientX, clientY)
    const hits = [...items]
      .filter(
        (item) =>
          world.x >= item.x &&
          world.x <= item.x + item.width &&
          world.y >= item.y &&
          world.y <= item.y + item.height,
      )
      .sort((a, b) => b.z - a.z)

    if (hits.length === 0) {
      return false
    }

    const selectedIndex = hits.findIndex((item) => item.id === selectedId)
    const next = hits[(selectedIndex + 1) % hits.length] ?? hits[0]
    setSelectedId(next.id)
    setContextMenu(null)
    return true
  }

  const startMove = (
    event: React.PointerEvent<HTMLDivElement>,
    item: MediaItem,
  ) => {
    const target = event.target as HTMLElement
    if (target.closest('button, input, .resize-handle')) {
      return
    }

    if (event.altKey) {
      event.preventDefault()
      event.stopPropagation()
      selectStackedItemAtPoint(event.clientX, event.clientY)
      return
    }

    event.currentTarget.setPointerCapture(event.pointerId)
    setSelectedId(item.id)
    setContextMenu(null)
    dragRef.current = {
      mode: 'move',
      id: item.id,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startX: item.x,
      startY: item.y,
    }
  }

  const startResize = (
    event: React.PointerEvent<HTMLButtonElement>,
    item: MediaItem,
    handle: ResizeHandle,
  ) => {
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    setSelectedId(item.id)
    setContextMenu(null)
    dragRef.current = {
      mode: 'resize',
      id: item.id,
      handle,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startX: item.x,
      startY: item.y,
      startWidth: item.width,
      startHeight: item.height,
      aspectRatio: item.aspectRatio,
    }
  }

  const startPan = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 2) {
      return
    }

    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setContextMenu(null)
    setIsPanning(true)
    dragRef.current = {
      mode: 'pan',
      startClientX: event.clientX,
      startClientY: event.clientY,
      startCameraX: camera.x,
      startCameraY: camera.y,
    }
  }

  const handlePointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current
    if (!drag) {
      return
    }

    const dx = (event.clientX - drag.startClientX) / viewScale
    const dy = (event.clientY - drag.startClientY) / viewScale

    if (drag.mode === 'pan') {
      setCamera({
        x: drag.startCameraX - dx,
        y: drag.startCameraY - dy,
      })
      return
    }

    if (drag.mode === 'move') {
      updateItem(drag.id, (item) => ({
        ...item,
        x: drag.startX + dx,
        y: drag.startY + dy,
      }))
      return
    }

    updateItem(drag.id, (item) => {
      let nextX = drag.startX
      let nextY = drag.startY
      let nextWidth = drag.startWidth
      let nextHeight = drag.startHeight
      const isCorner = drag.handle.length === 2

      if (isCorner) {
        const widthDelta = drag.handle.includes('w') ? -dx : dx
        const heightDelta = drag.handle.includes('n') ? -dy : dy
        const dominantDelta =
          Math.abs(widthDelta) >= Math.abs(heightDelta) * drag.aspectRatio
            ? widthDelta
            : heightDelta * drag.aspectRatio

        nextWidth = clamp(
          drag.startWidth + dominantDelta,
          MIN_WIDTH,
          Number.MAX_SAFE_INTEGER,
        )
        nextHeight = Math.max(nextWidth / drag.aspectRatio, MIN_HEIGHT)
        nextWidth = nextHeight * drag.aspectRatio

        if (drag.handle.includes('w')) {
          nextX = drag.startX + drag.startWidth - nextWidth
        }
        if (drag.handle.includes('n')) {
          nextY = drag.startY + drag.startHeight - nextHeight
        }
      } else {
        if (drag.handle === 'e') {
          nextWidth = drag.startWidth + dx
        }
        if (drag.handle === 's') {
          nextHeight = drag.startHeight + dy
        }
        if (drag.handle === 'w') {
          nextWidth = drag.startWidth - dx
          nextX = drag.startX + drag.startWidth - nextWidth
        }
        if (drag.handle === 'n') {
          nextHeight = drag.startHeight - dy
          nextY = drag.startY + drag.startHeight - nextHeight
        }

        nextWidth = Math.max(nextWidth, MIN_WIDTH)
        nextHeight = Math.max(nextHeight, MIN_HEIGHT)

        if (drag.handle === 'w') {
          nextX = drag.startX + drag.startWidth - nextWidth
        }
        if (drag.handle === 'n') {
          nextY = drag.startY + drag.startHeight - nextHeight
        }
      }

      return {
        ...item,
        x: nextX,
        y: nextY,
        width: nextWidth,
        height: nextHeight,
      }
    })
  }

  const stopDrag = () => {
    if (dragRef.current?.mode === 'pan' || isPanning) {
      setIsPanning(false)
    }
    dragRef.current = null
  }

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey) {
      return
    }

    event.preventDefault()
    const nextScale = clamp(
      viewScale * (event.deltaY > 0 ? 0.9 : 1.1),
      0.15,
      5,
    )
    const anchorBefore = screenToWorld(event.clientX, event.clientY)
    setViewScale(nextScale)
    setCamera({
      x: anchorBefore.x - event.clientX / nextScale,
      y: anchorBefore.y - event.clientY / nextScale,
    })
  }

  useEffect(() => {
    const handleResize = () => {
      setViewportSize(getWorkspaceSize())
    }

    window.addEventListener('resize', handleResize)

    return () => {
      window.removeEventListener('resize', handleResize)
    }
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) {
      return
    }

    const ctx = canvas.getContext('2d')
    if (!ctx) {
      return
    }

    let animationFrame = 0

    const draw = () => {
      const pixelRatio = window.devicePixelRatio || 1
      const displayWidth = viewportSize.width
      const displayHeight = viewportSize.height

      if (
        canvas.width !== Math.floor(displayWidth * pixelRatio) ||
        canvas.height !== Math.floor(displayHeight * pixelRatio)
      ) {
        canvas.width = Math.floor(displayWidth * pixelRatio)
        canvas.height = Math.floor(displayHeight * pixelRatio)
      }

      canvas.style.width = `${displayWidth}px`
      canvas.style.height = `${displayHeight}px`

      ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
      ctx.clearRect(0, 0, displayWidth, displayHeight)
      ctx.fillStyle = '#10131a'
      ctx.fillRect(0, 0, displayWidth, displayHeight)

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)'
      ctx.lineWidth = 1
      const scaledGrid = GRID_SIZE * viewScale
      const startX = ((-camera.x * viewScale) % scaledGrid) - scaledGrid
      const startY = ((-camera.y * viewScale) % scaledGrid) - scaledGrid

      for (let x = startX; x <= displayWidth + scaledGrid; x += scaledGrid) {
        ctx.beginPath()
        ctx.moveTo(x, 0)
        ctx.lineTo(x, displayHeight)
        ctx.stroke()
      }
      for (let y = startY; y <= displayHeight + scaledGrid; y += scaledGrid) {
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.lineTo(displayWidth, y)
        ctx.stroke()
      }

      sortedItems.forEach((item) => {
        const source =
          item.kind === 'video'
            ? videoRefs.current.get(item.id)
            : imageRefs.current.get(item.id)

        if (source) {
          const screen = worldToScreen(item.x, item.y)
          try {
            ctx.drawImage(
              source,
              screen.x,
              screen.y,
              item.width * viewScale,
              item.height * viewScale,
            )
          } catch {
            // Media can be briefly unavailable while metadata is loading.
          }
        }

        if (selectedId === item.id) {
          const screen = worldToScreen(item.x, item.y)
          ctx.strokeStyle = '#58d5ff'
          ctx.lineWidth = 3
          ctx.strokeRect(
            screen.x + 1.5,
            screen.y + 1.5,
            item.width * viewScale - 3,
            item.height * viewScale - 3,
          )
        }
      })

      animationFrame = requestAnimationFrame(draw)
    }

    draw()

    return () => cancelAnimationFrame(animationFrame)
  }, [camera, selectedId, sortedItems, viewportSize, viewScale, worldToScreen])

  useEffect(() => {
    videoRefs.current.forEach((video, id) => {
      const item = items.find((candidate) => candidate.id === id)
      if (!item) {
        return
      }

      video.loop = true
      video.muted = true
      video.playsInline = true

      if (item.playing) {
        void video.play().catch(() => {
          updateItem(id, (current) => ({ ...current, playing: false }))
        })
      } else {
        video.pause()
      }
    })
  }, [items, updateItem])

  useEffect(() => {
    const urls = objectUrls.current

    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url))
      urls.clear()
    }
  }, [])

  useEffect(() => {
    const closeMenu = () => setContextMenu(null)
    window.addEventListener('click', closeMenu)

    return () => {
      window.removeEventListener('click', closeMenu)
    }
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable

      if (isTyping) {
        return
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
        event.preventDefault()
        copySelectedItem()
        setContextMenu(null)
        return
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
        event.preventDefault()
        pasteCopiedItem()
        setContextMenu(null)
        return
      }

      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectedId) {
          event.preventDefault()
          deleteItem(selectedId)
        }
        return
      }

      if (event.key === 'Escape') {
        setSelectedId(null)
        setContextMenu(null)
      }
    }

    window.addEventListener('keydown', handleKeyDown)

    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [copySelectedItem, pasteCopiedItem, selectedId])

  return (
    <main className="app-shell" onWheel={handleWheel}>
      <header className="topbar">
        <label className="file-button">
          添加视频和图片
          <input
            type="file"
            accept="video/*,image/*"
            multiple
            onChange={(event) => {
              if (event.target.files) {
                addFiles(event.target.files)
              }
              event.currentTarget.value = ''
            }}
          />
        </label>
        <div className="zoom-readout">{Math.round(viewScale * 100)}%</div>
      </header>

      <section className="workspace">
        <div
          className={`stage ${isPanning ? 'panning' : ''}`}
          onContextMenu={(event) => event.preventDefault()}
          onPointerDown={(event) => {
            const target = event.target as HTMLElement
            if (target.closest('.media-frame, button, input, .context-menu')) {
              return
            }
            startPan(event)
          }}
          onPointerMove={handlePointerMove}
          onPointerUp={stopDrag}
          onPointerCancel={stopDrag}
        >
            <canvas
              ref={canvasRef}
              aria-label="Canvas media preview"
            />

            {items.length === 0 && (
              <label className="drop-start">
                <input
                  type="file"
                  accept="video/*,image/*"
                  multiple
                  onChange={(event) => {
                    if (event.target.files) {
                      addFiles(event.target.files)
                    }
                    event.currentTarget.value = ''
                  }}
                />
                <strong>添加本地媒体</strong>
                <span>支持多个视频同屏播放，也可以投入图片。按住 Ctrl 滚轮缩放画布。</span>
              </label>
            )}

            {visibleItems.map(({ item, screen }) => (
              <div
                className={`media-frame ${item.id === selectedId ? 'selected' : ''}`}
                key={item.id}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  setSelectedId(item.id)
                  setContextMenu({
                    id: item.id,
                    x: event.clientX,
                    y: event.clientY,
                  })
                }}
                onPointerDown={(event) => startMove(event, item)}
                style={{
                  left: screen.x,
                  top: screen.y,
                  width: item.width * viewScale,
                  height: item.height * viewScale,
                  zIndex: item.z,
                }}
              >
                <div className="frame-label">
                  <span>{item.name}</span>
                  <span>{item.kind === 'video' ? 'loop' : 'image'}</span>
                </div>

                {item.kind === 'video' && (
                  <div className="frame-controls">
                    <button type="button" onClick={() => togglePlayback(item.id)}>
                      {item.playing ? '暂停' : '播放'}
                    </button>
                    <input
                      aria-label={`${item.name} 进度`}
                      type="range"
                      min={0}
                      max={item.duration || 0}
                      step={0.01}
                      value={item.currentTime}
                      onChange={(event) =>
                        seekVideo(item.id, Number(event.target.value))
                      }
                    />
                    <span>
                      {formatTime(item.currentTime)} / {formatTime(item.duration)}
                    </span>
                  </div>
                )}

                {resizeHandles.map((handle) => (
                  <button
                    aria-label={`调整 ${item.name} ${handle} 大小`}
                    className={`resize-handle resize-${handle}`}
                    key={handle}
                    type="button"
                    onPointerDown={(event) => startResize(event, item, handle)}
                  />
                ))}
              </div>
            ))}

            {contextMenu && (
              <div
                className="context-menu"
                style={{ left: contextMenu.x, top: contextMenu.y }}
                onClick={(event) => event.stopPropagation()}
              >
                <button type="button" onClick={() => bringToFront(contextMenu.id)}>
                  置于顶层
                </button>
                <button type="button" onClick={() => moveForward(contextMenu.id)}>
                  上移一层
                </button>
                <button type="button" onClick={() => moveBackward(contextMenu.id)}>
                  下移一层
                </button>
                <button type="button" onClick={() => sendToBack(contextMenu.id)}>
                  置于底层
                </button>
                <button type="button" onClick={() => duplicateItem(contextMenu.id)}>
                  复制窗口
                </button>
                <button type="button" onClick={() => deleteItem(contextMenu.id)}>
                  删除
                </button>
              </div>
            )}
        </div>
      </section>

      <div className="hidden-media" aria-hidden="true">
        {items.map((item) =>
          item.kind === 'video' ? (
            <video
              key={item.id}
              ref={(element) => {
                if (element) {
                  videoRefs.current.set(item.id, element)
                } else {
                  videoRefs.current.delete(item.id)
                }
              }}
              src={item.url}
              loop
              muted
              playsInline
              onLoadedMetadata={(event) => {
                const video = event.currentTarget
                updateItem(item.id, (current) => ({
                  ...current,
                  duration: video.duration || 0,
                  ...(current.width === 360 && video.videoWidth && video.videoHeight
                    ? (() => {
                        const aspectRatio = video.videoWidth / video.videoHeight
                        const width = Math.min(420, video.videoWidth)
                        return {
                          width,
                          height: width / aspectRatio,
                          aspectRatio,
                        }
                      })()
                    : {}),
                }))
              }}
              onTimeUpdate={(event) => {
                const video = event.currentTarget
                updateItem(item.id, (current) => ({
                  ...current,
                  currentTime: video.currentTime,
                  duration: video.duration || current.duration,
                }))
              }}
            />
          ) : (
            <img
              key={item.id}
              ref={(element) => {
                if (element) {
                  imageRefs.current.set(item.id, element)
                } else {
                  imageRefs.current.delete(item.id)
                }
              }}
              src={item.url}
              alt=""
              onLoad={(event) => {
                const image = event.currentTarget
                const aspect = image.naturalWidth / image.naturalHeight || 1.5
                updateItem(item.id, (current) => {
                  if (current.width !== 300 || current.height !== 200) {
                    return current
                  }

                  const width = Math.min(380, image.naturalWidth || 300)
                  return {
                    ...current,
                    width,
                    height: Math.max(MIN_HEIGHT, width / aspect),
                    aspectRatio: aspect,
                  }
                })
              }}
            />
          ),
        )}
      </div>
    </main>
  )
}

export default App
