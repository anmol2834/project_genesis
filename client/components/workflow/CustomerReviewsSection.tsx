"use client";

import * as React from "react";
import Image from "next/image";
import { ArrowLeft, ArrowRight } from "lucide-react";
import {
  CLIENT_STORIES,
  type ClientStoryItem,
} from "./reviews-config";
import styles from "./CustomerReviewsSection.module.scss";

interface CustomerReviewsSectionProps {
  stories?: readonly ClientStoryItem[];
}

export function CustomerReviewsSection({
  stories = CLIENT_STORIES,
}: CustomerReviewsSectionProps) {
  const [activeIndex, setActiveIndex] = React.useState(0);
  const total = stories.length;

  const handlePrev = () => {
    setActiveIndex((prev) => (prev - 1 + total) % total);
  };

  const handleNext = () => {
    setActiveIndex((prev) => (prev + 1) % total);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      handlePrev();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      handleNext();
    }
  };

  // Pick 3 consecutive items wrapping cleanly around the 6-client deck
  const visibleStories = [
    stories[activeIndex % total],
    stories[(activeIndex + 1) % total],
    stories[(activeIndex + 2) % total],
  ];

  return (
    <section
      id="reviews"
      className={styles.sectionRoot}
      aria-labelledby="reviews-heading"
    >
      <div className={styles.container}>
        <div className={styles.headerRow}>
          <h2 id="reviews-heading" className={styles.sectionTitle}>
            Client stories
          </h2>

          <div
            className={styles.carouselControls}
            role="group"
            aria-label="Client stories navigation"
          >
            <button
              type="button"
              onClick={handlePrev}
              onKeyDown={handleKeyDown}
              aria-label="Previous client story"
              className={styles.navArrowBtn}
            >
              <ArrowLeft size={16} aria-hidden="true" />
            </button>

            <div className={styles.dotsRow}>
              {stories.map((story, idx) => {
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={story.id}
                    type="button"
                    aria-label={`Show client story ${idx + 1}: ${story.name}`}
                    aria-pressed={isActive}
                    onClick={() => setActiveIndex(idx)}
                    onKeyDown={handleKeyDown}
                    className={styles.dotBtn}
                  >
                    <span
                      className={`${styles.dotCircle} ${
                        isActive ? styles.dotCircleActive : ""
                      }`}
                      aria-hidden="true"
                    />
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleNext}
              onKeyDown={handleKeyDown}
              aria-label="Next client story"
              className={styles.navArrowBtn}
            >
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div
          key={activeIndex}
          className={styles.storiesGrid}
          aria-live="polite"
        >
          {visibleStories.map((story) => (
            <article key={story.id} className={styles.storyCard}>
              <div className={styles.speechBubble}>
                <blockquote className={styles.quoteText}>
                  {story.quote}
                </blockquote>
                <span className={styles.bubblePointer} aria-hidden="true" />
              </div>

              <div className={styles.avatarWrapper}>
                <Image
                  src={story.avatar}
                  alt={story.name}
                  width={70}
                  height={70}
                  className={styles.avatarImage}
                />
              </div>

              <h3 className={styles.authorName}>{story.name}</h3>
              <p className={styles.authorRole}>{story.role}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
