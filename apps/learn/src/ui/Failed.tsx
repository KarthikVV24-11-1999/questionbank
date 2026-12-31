/** A read that failed is not an empty answer: it is said, and can be asked for again. */
export function Failed({ message, again }: { readonly message: string; readonly again: () => void }) {
  return (
    <>
      <p role="alert">We couldn’t load this. {message}</p>
      <p>
        <button type="button" className="qb-button" onClick={again}>
          Try again
        </button>
      </p>
    </>
  );
}
