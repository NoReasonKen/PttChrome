import { useRef } from "react";
import {
  LARGE_CARDS,
  ageOf,
  boardColor,
  scoreOf,
  sectionsOf,
  shortNameOf,
} from "../../js/headlines_data";
import { i18n } from "../../js/i18n";
import { needsReferer } from "../ImagePreviewer";
import { NoBoards } from "./NoBoards";
import { useHeadlines } from "./useHeadlines";
import { useNearPictures, usePicture } from "./usePictures";
import "./HeadlinePage.css";

// The headline page (頭條頁, docs/home-dashboard.md "Headline page"): each board's hottest
// recent articles as cards. It draws the controller's state (js/headlines.js) and is drawn
// twice while a live copy of the main view is up.

const fmt = (key, vars) =>
  i18n(key).replace(/\{(\w+)\}/g, (match, name) => vars[name] ?? match);

// Its room is kept while the picture loads.
function Picture({ pictures, picture, href, large }) {
  const src = picture?.src;
  return (
    <div
      className="headlinePicture"
      data-headline-picture={href}
      data-large={large ? "" : undefined}
    >
      {src && (
        <img
          key={src}
          alt=""
          draggable={false}
          decoding="async"
          {...(needsReferer(src) ? {} : { referrerPolicy: "no-referrer" })}
          src={src}
          onLoad={(e) =>
            pictures.loadedAt(href, large, src, e.currentTarget.naturalWidth)
          }
          onError={() => pictures.failedAt(href, large, src)}
        />
      )}
    </div>
  );
}

// `large`: one of its section's first. A card whose picture cannot be shown keeps the room
// of the picture, so its text does not move.
function Card({ section, item, large, at, pictures }) {
  const href = pictures && item.picture;
  const picture = usePicture(pictures, href, large);
  const score = scoreOf(item.nrec);
  const age = ageOf(item.createdAt, at);
  const shortName = shortNameOf(section.title);
  return (
    <div
      className="headlineCard"
      data-main-view-row={`${section.board}/${item.aid}`}
      data-headline-board={section.board}
      data-headline-aid={item.aid}
      data-size={href ? (large ? "large" : "small") : "text"}
      data-pictured={picture?.loaded ? "" : undefined}
    >
      {href && <Picture {...{ pictures, picture, href, large }} />}
      <div className="headlineText">
        <div className="headlineMeta">
          <span className="headlineBoard">
            <b
              className="headlineShortName"
              style={{ backgroundColor: boardColor(section.board) }}
            >
              {shortName || section.board}
            </b>
            {shortName && <span>{section.board}</span>}
          </span>
          {score.text && <span className={score.color}>{score.text}</span>}
          {age && <span className="headlineAge">{fmt(age.key, age)}</span>}
        </div>
        <div className="headlineTitle">{item.title}</div>
        <div className="headlineAuthor">{item.author}</div>
      </div>
    </div>
  );
}

function Section({ section, at, pictures, expand, collapse }) {
  const { board, title, items, more, fewer } = section;
  return (
    <section data-headline-section={board}>
      <header className="headlineBoardHead">
        <h2>{fmt("headlines_ofBoard", { board })}</h2>
        {title && <p className="headlineBoardTitle">{title}</p>}
      </header>
      {items.map((item, i) => (
        <Card
          key={item.aid}
          large={i < LARGE_CARDS}
          {...{ section, item, at, pictures }}
        />
      ))}
      {more + fewer > 0 && (
        <button
          type="button"
          className="headlinesMore"
          onClick={() => (more ? expand : collapse)(board)}
        >
          {more
            ? fmt("headlines_showAll", { n: more })
            : fmt("headlines_showFewer", { n: fewer })}
        </button>
      )}
    </section>
  );
}

function nothingThere({ list, loading, slow, failed }, mobile) {
  if (list) return i18n("headlines_none");
  if (loading)
    return i18n(slow ? "headlines_loadingSlow" : "headlines_loading");
  if (failed)
    return i18n(mobile ? "headlines_failed" : "headlines_failedDesktop");
  return "";
}

export function HeadlinePage({ pttchrome, mobile }) {
  const { headlines, mainView } = pttchrome;
  const ref = useRef(null);
  const state = useHeadlines(headlines, ref);
  useNearPictures(ref, mainView, headlines.pictures);
  const { list, boards, expanded } = state;
  const sections = list ? sectionsOf(list, boards, expanded) : [];
  return (
    <div className="headlines" ref={ref}>
      {!boards.length ? (
        <NoBoards mobile={mobile} />
      ) : sections.length ? (
        sections.map((section) => (
          <Section
            key={section.board}
            section={section}
            at={state.shownAt}
            pictures={state.showPictures ? headlines.pictures : null}
            expand={(board) => headlines.expand(board)}
            collapse={(board) => headlines.collapse(board)}
          />
        ))
      ) : (
        <p className="headlinesNone" role="status">
          {nothingThere(state, mobile)}
        </p>
      )}
    </div>
  );
}
