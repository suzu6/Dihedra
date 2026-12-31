import { useEffect, useRef } from 'react'
import { Viewer, type PlayableSource } from 'dihedra/viewer'

type Props = { source: PlayableSource; frame: number; selection: number[]; onSelect(atoms: number[]): void }

export function Molecule({ source, frame, selection, onSelect }: Props) {
  const box = useRef<HTMLDivElement>(null), viewer = useRef<Viewer>(null), latest = useRef({ frame, selection, onSelect })
  latest.current = { frame, selection, onSelect }

  useEffect(() => {
    const v = (viewer.current = new Viewer(box.current!))
    v.on('select', atoms => latest.current.onSelect(atoms))
    return () => { viewer.current = null; v.destroy() }
  }, [])
  useEffect(() => {
    const v = viewer.current!
    v.load(source, { frame: latest.current.frame }).then(shown => { if (shown) v.set({ selection: latest.current.selection }) }, console.error)
  }, [source])
  useEffect(() => { if (viewer.current?.length) viewer.current.seek(frame).catch(console.error) }, [frame])
  useEffect(() => { if (viewer.current?.length) viewer.current.set({ selection }) }, [selection])

  return <div ref={box} style={{ height: 320 }} />
}
