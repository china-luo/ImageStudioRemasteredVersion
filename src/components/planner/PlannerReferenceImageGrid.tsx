import { useState, type DragEvent } from 'react'
import type { InputImage } from '../../types'
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon } from '../icons'

type PlannerReferenceImageGridProps = {
  images: InputImage[]
  labels?: Record<string, string>
  onRemove: (index: number) => void
  onLabelChange?: (imageId: string, label: string) => void
  onMove?: (fromIndex: number, toIndex: number) => void
  disabled?: boolean
}

export default function PlannerReferenceImageGrid({
  images,
  labels,
  onRemove,
  onLabelChange,
  onMove,
  disabled = false,
}: PlannerReferenceImageGridProps) {
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null)
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null)
  const canReorder = !disabled && Boolean(onMove) && images.length > 1

  const handleDragStart = (event: DragEvent<HTMLDivElement>, index: number) => {
    if (!canReorder) return
    setDraggingIndex(index)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(index))
  }

  const handleDragOver = (event: DragEvent<HTMLDivElement>, index: number) => {
    if (!canReorder || draggingIndex === null) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    if (dragOverIndex !== index) setDragOverIndex(index)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>, toIndex: number) => {
    if (!canReorder || draggingIndex === null) return
    event.preventDefault()
    event.stopPropagation()
    const fromIndex = draggingIndex
    setDraggingIndex(null)
    setDragOverIndex(null)
    if (fromIndex !== toIndex) onMove?.(fromIndex, toIndex)
  }

  const handleDragEnd = () => {
    setDraggingIndex(null)
    setDragOverIndex(null)
  }

  return (
    <div className="mt-3.5 grid grid-cols-[repeat(auto-fill,minmax(100px,1fr))] gap-2.5 sm:grid-cols-[repeat(auto-fill,110px)]">
      {images.map((image, index) => {
        const isDragging = draggingIndex === index
        const isDragOver = dragOverIndex === index && draggingIndex !== index
        return (
          <div
            key={image.id}
            draggable={canReorder}
            onDragStart={(event) => handleDragStart(event, index)}
            onDragOver={(event) => handleDragOver(event, index)}
            onDragLeave={() => dragOverIndex === index && setDragOverIndex(null)}
            onDrop={(event) => handleDrop(event, index)}
            onDragEnd={handleDragEnd}
            className={`group flex flex-col overflow-hidden rounded-xl bg-[var(--surface-solid)] shadow-[0_0_0_1px_var(--line),0_4px_12px_-6px_rgb(15_23_42/0.18)] transition ${
              isDragOver
                ? 'ring-2 ring-[var(--accent)] shadow-[0_0_0_1px_var(--accent-ring)]'
                : 'hover:shadow-[0_0_0_1px_var(--accent-ring),0_8px_18px_-8px_rgb(79_70_229/0.3)]'
            } ${isDragging ? 'opacity-50' : ''} ${canReorder ? 'cursor-grab active:cursor-grabbing' : ''}`}
          >
            <div className="relative aspect-square overflow-hidden bg-[var(--surface-inset)]">
              <img
                src={image.dataUrl}
                alt={`参考图 ${index + 1}`}
                draggable={false}
                className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
              />
              <span className="absolute bottom-1.5 left-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-black/65 px-1.5 text-[10px] font-bold text-white backdrop-blur-sm">
                {index + 1}
              </span>
              {canReorder && (
                <div className="absolute bottom-1.5 right-1.5 flex items-center gap-0.5 rounded-full bg-black/60 p-0.5 text-white opacity-100 backdrop-blur-sm transition sm:opacity-0 sm:group-hover:opacity-100">
                  <button
                    type="button"
                    disabled={disabled || index === 0}
                    onClick={() => onMove?.(index, index - 1)}
                    aria-label={`前移参考图 ${index + 1}`}
                    title="左移一位"
                    className="flex h-5 w-5 items-center justify-center rounded-full transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <ChevronLeftIcon className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={disabled || index === images.length - 1}
                    onClick={() => onMove?.(index, index + 1)}
                    aria-label={`后移参考图 ${index + 1}`}
                    title="右移一位"
                    className="flex h-5 w-5 items-center justify-center rounded-full transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <ChevronRightIcon className="h-3 w-3" />
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={() => onRemove(index)}
                disabled={disabled}
                className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white opacity-100 backdrop-blur-sm transition hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-40 sm:opacity-0 sm:group-hover:opacity-100"
                aria-label={`删除参考图 ${index + 1}`}
              >
                <CloseIcon className="h-3.5 w-3.5" />
              </button>
            </div>
            {onLabelChange && (
              <input
                type="text"
                value={labels?.[image.id] ?? ''}
                onChange={(event) => onLabelChange(image.id, event.target.value)}
                onDragStart={(event) => event.stopPropagation()}
                disabled={disabled}
                maxLength={40}
                placeholder="标注(如主机)"
                aria-label={`参考图 ${index + 1} 标签`}
                className="w-full border-t border-[var(--line)] bg-transparent px-2 py-1 text-[11px] text-[var(--text-1)] placeholder:text-[var(--text-3)] focus:bg-[var(--surface-inset)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
              />
            )}
          </div>
        )
      })}
    </div>
  )
}
