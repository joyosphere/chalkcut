/** @jsxImportSource preact */
import * as css from './empty-library.css'

const title = 'No clips yet.'

export function EmptyLibrary() {
  return <div class={css.wall}>
    <div aria-hidden="true" class={css.start}>
      <span class={css.hold} />
      <span class={css.strip} />
    </div>
    <h2 class={css.label} aria-label={title}>
      <span class={css.marker} aria-hidden="true">
        {title.split(' ').map((word, index) => <>{index > 0 && ' '}
          <span class={css.word}>{[...word].map(letter => <span class={css.letter}>{letter}</span>)}</span>
        </>)}
      </span>
    </h2>
    <p class={css.hint}>Wear your registered sticker on your back when you climb.</p>
  </div>
}
