"use client";

import * as React from "react";
import Image from "next/image";
import {
  CheckSquare,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  ShieldCheck,
  Square,
} from "lucide-react";
import {
  FIXED_WORKSPACE_QUESTION,
  SAMPLE_WORKSPACES,
  SAMPLE_WORKSPACE_ORDER,
  type SampleWorkspaceId,
} from "./workspaces-faq-fixture";
import styles from "./SampleWorkspacesSection.module.scss";

export function SampleWorkspacesSection() {
  const [activeWorkspaceId, setActiveWorkspaceId] =
    React.useState<SampleWorkspaceId>("tara");
  // Open with one item highlighted on initial load; clearing occurs when switching folders
  const [selectedItemId, setSelectedItemId] = React.useState<string | null>(
    SAMPLE_WORKSPACES.tara.defaultSelectedItemId
  );

  const tabRefs = React.useRef<
    Partial<Record<SampleWorkspaceId, HTMLButtonElement | null>>
  >({});

  const workspace = SAMPLE_WORKSPACES[activeWorkspaceId];

  const handleSelectWorkspace = (nextId: SampleWorkspaceId) => {
    setActiveWorkspaceId(nextId);
    // Clear any previous selection when switching folders so data never carries over
    setSelectedItemId(null);
  };

  const handleTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      const nextId =
        SAMPLE_WORKSPACE_ORDER[(index + 1) % SAMPLE_WORKSPACE_ORDER.length];
      handleSelectWorkspace(nextId);
      tabRefs.current[nextId]?.focus();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      const prevId =
        SAMPLE_WORKSPACE_ORDER[
          (index - 1 + SAMPLE_WORKSPACE_ORDER.length) %
            SAMPLE_WORKSPACE_ORDER.length
        ];
      handleSelectWorkspace(prevId);
      tabRefs.current[prevId]?.focus();
    }
  };

  const handleSelectAnswerItem = (itemId: string) => {
    setSelectedItemId((prev) => (prev === itemId ? null : itemId));
  };

  return (
    <section
      id="features"
      className={styles.sectionRoot}
      aria-labelledby="sample-workspaces-heading"
    >
      <div className={styles.container}>
        <header className={styles.sectionHeader}>
          <div className={styles.headerTopRow}>
            <span className={styles.demoLabelPill}>
              <FolderOpen size={12} aria-hidden="true" />
              <span>Sample workspaces</span>
            </span>
          </div>

          <h2 id="sample-workspaces-heading" className={styles.sectionTitle}>
            Same question. Different company answers.
          </h2>
          <p className={styles.sectionSubtitle}>
            One employee question stays fixed while each organization’s
            uploaded source and supporting evidence switch together.
          </p>
        </header>

        <div className={styles.folderComposition}>
          {/* 3 Labeled Folder Tabs along top */}
          <div
            className={styles.folderTabsRow}
            role="tablist"
            aria-label="Sample workspaces folder selector"
          >
            {SAMPLE_WORKSPACE_ORDER.map((id, idx) => {
              const ws = SAMPLE_WORKSPACES[id];
              const isSelected = activeWorkspaceId === id;
              return (
                <button
                  key={ws.id}
                  ref={(el) => {
                    tabRefs.current[ws.id] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`ws-tab-${ws.id}`}
                  aria-selected={isSelected}
                  aria-controls={`ws-panel-${ws.id}`}
                  onClick={() => handleSelectWorkspace(ws.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  className={`${styles.folderTabBtn} ${
                    isSelected ? styles.folderTabBtnActive : ""
                  }`}
                >
                  <div className={styles.tabTitleLine}>
                    <span className={styles.tabCompanyName}>
                      {ws.companyName}
                    </span>
                    <span className={styles.tabBusinessType}>
                      {ws.businessType}
                    </span>
                  </div>
                  <span className={styles.tabSourceFile}>
                    {ws.format === "spreadsheet" ? (
                      <FileSpreadsheet size={12} aria-hidden="true" />
                    ) : (
                      <FileText size={12} aria-hidden="true" />
                    )}
                    <span>{ws.uploadedSource}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* Open Two-Page Folder Body */}
          <div
            id={`ws-panel-${workspace.id}`}
            role="tabpanel"
            aria-labelledby={`ws-tab-${workspace.id}`}
            className={styles.openFolderBody}
          >
            {/* LEFT FOLDER PAGE (Desktop): Recognizable Format Excerpt */}
            <div
              className={styles.leftDocumentPage}
              aria-label={`Uploaded document excerpt for ${workspace.companyName}`}
            >
              <div className={styles.docFrameHeader}>
                <div className={styles.docTitleGroup}>
                  {workspace.format === "spreadsheet" ? (
                    <FileSpreadsheet size={15} aria-hidden="true" />
                  ) : (
                    <FileText size={15} aria-hidden="true" />
                  )}
                  <span className={styles.docFileName}>
                    {workspace.uploadedSource}
                  </span>
                </div>
                <span className={styles.docFormatPill}>
                  {workspace.sourceKindLabel}
                </span>
              </div>

              {/* Shape A: Tara Studio Signed Brief (PDF) */}
              {workspace.format === "brief" && workspace.briefMeta ? (
                <div className={styles.briefSheetCard}>
                  <h3 className={styles.briefDocTitle}>
                    {workspace.briefMeta.docHeading}
                  </h3>

                  {workspace.briefMeta.paragraphs.map((para) => {
                    const isMatch = selectedItemId === para.linkedItemId;
                    return (
                      <p
                        key={para.id}
                        className={`${styles.briefParagraph} ${
                          isMatch ? styles.briefParagraphActive : ""
                        }`}
                      >
                        <span className={styles.briefClauseNum}>
                          {para.clauseNum}
                        </span>
                        {para.prefix}
                        {isMatch ? (
                          <mark className={styles.evidenceMark}>
                            {para.highlightText}
                          </mark>
                        ) : (
                          <span>{para.highlightText}</span>
                        )}
                        {para.suffix}
                      </p>
                    );
                  })}

                  <div className={styles.briefSignOffBar}>
                    <span className={styles.signedBadge}>
                      <ShieldCheck size={13} aria-hidden="true" />
                      <span>Signed-off onboarding record</span>
                    </span>
                    <span className={styles.signOffMeta}>
                      {workspace.briefMeta.signOffLine}
                    </span>
                  </div>
                </div>
              ) : null}

              {/* Shape B: Saha Field Services Spreadsheet (XLSX) */}
              {workspace.format === "spreadsheet" && workspace.sheetMeta ? (
                <div className={styles.sheetFrameCard}>
                  <div className={styles.sheetTableWrap}>
                    <table
                      className={styles.sheetTable}
                      aria-label={`${workspace.uploadedSource} grid`}
                    >
                      <thead>
                        <tr className={styles.sheetColLetterRow}>
                          <th scope="col" aria-label="Row" />
                          <th scope="col">A</th>
                          <th scope="col">B</th>
                          <th scope="col">C</th>
                        </tr>
                        <tr>
                          <th scope="col">1</th>
                          <th scope="col">{workspace.sheetMeta.columns[0]}</th>
                          <th scope="col">{workspace.sheetMeta.columns[1]}</th>
                          <th scope="col">{workspace.sheetMeta.columns[2]}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {workspace.sheetMeta.rows.map((row) => {
                          const isCellMatch =
                            row.linkedItemId !== null &&
                            selectedItemId === row.linkedItemId;
                          return (
                            <tr key={row.rowNumber}>
                              <th scope="row" className={styles.rowIdxCell}>
                                {row.rowNumber}
                              </th>
                              <td className={styles.sheetCodeCell}>
                                {row.cellA}
                              </td>
                              <td
                                className={`${styles.sheetValueCell} ${
                                  isCellMatch ? styles.sheetValueCellActive : ""
                                }`}
                              >
                                {row.cellB}
                              </td>
                              <td className={styles.sheetRuleCell}>
                                {row.cellC}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div className={styles.sheetTabFooter}>
                    <span className={styles.sheetTabChip}>
                      {workspace.sheetMeta.sheetTab}
                    </span>
                  </div>
                </div>
              ) : null}

              {/* Shape C: Northline Learning Labeled Intake Form (PDF) */}
              {workspace.format === "form" && workspace.formMeta ? (
                <div className={styles.intakeFormCard}>
                  <div className={styles.formTopCodeRow}>
                    <span className={styles.formCodeTag}>
                      {workspace.formMeta.formCode}
                    </span>
                  </div>
                  <h3 className={styles.formHeading}>
                    {workspace.formMeta.formTitle}
                  </h3>

                  <div className={styles.formFieldsStack}>
                    {workspace.formMeta.fields.map((field) => {
                      const isFieldMatch =
                        field.linkedItemId !== null &&
                        selectedItemId === field.linkedItemId;
                      return (
                        <div
                          key={field.fieldCode}
                          className={`${styles.formFieldBox} ${
                            isFieldMatch ? styles.formFieldBoxActive : ""
                          }`}
                        >
                          <div className={styles.formFieldCaption}>
                            <span>{field.fieldCode}</span>
                            <span>{field.label}</span>
                          </div>
                          <p className={styles.formFieldText}>
                            {field.valuePrefix}
                            {isFieldMatch ? (
                              <mark className={styles.evidenceMark}>
                                {field.highlightValue}
                              </mark>
                            ) : (
                              <span>{field.highlightValue}</span>
                            )}
                            {field.valueSuffix}
                          </p>
                        </div>
                      );
                    })}
                  </div>

                  <div className={styles.formModesRow}>
                    <span className={styles.formModeOption}>
                      <CheckSquare size={14} aria-hidden="true" />
                      <span>{workspace.formMeta.deliveryModes[0]}</span>
                    </span>
                    <span className={styles.formModeOption}>
                      <Square size={14} aria-hidden="true" />
                      <span>{workspace.formMeta.deliveryModes[1]}</span>
                    </span>
                  </div>
                </div>
              ) : null}
            </div>

            {/* RIGHT FOLDER PAGE: Fixed Question + 3-Item Interactive Answer */}
            <div
              className={styles.rightChatPage}
              aria-label={`proxipilot chat response for ${workspace.companyName}`}
            >
              <div className={styles.chatHeaderRow}>
                <span className={styles.chatBrand}>
                  <Image
                    src="/android-chrome-192x192.png"
                    alt=""
                    width={16}
                    height={16}
                  />
                  <span>proxipilot chat</span>
                </span>
                <span className={styles.isolatedBadge}>
                  {workspace.companyName} · Isolated
                </span>
              </div>

              <div className={styles.fixedQuestionBox}>
                <span className={styles.questionMeta}>Employee question</span>
                <p className={styles.fixedQuestionText}>
                  {FIXED_WORKSPACE_QUESTION}
                </p>
              </div>

              <div className={styles.answerBlock}>
                <div className={styles.answerLabelRow}>
                  <span className={styles.answerEyebrow}>proxipilot answer</span>
                  <span className={styles.sourceRefHint}>
                    {workspace.uploadedSource}
                  </span>
                </div>

                <p className={styles.answerProseSummary}>
                  {workspace.answerLead}
                </p>

                <div
                  className={styles.answerItemsStack}
                  role="group"
                  aria-label="Inspect supporting source items"
                >
                  {workspace.answerItems.map((item, idx) => {
                    const isItemSelected = selectedItemId === item.id;
                    return (
                      <div key={item.id} className={styles.answerItemGroup}>
                        <button
                          type="button"
                          aria-pressed={isItemSelected}
                          aria-expanded={isItemSelected}
                          onClick={() => handleSelectAnswerItem(item.id)}
                          className={`${styles.answerItemBtn} ${
                            isItemSelected ? styles.answerItemBtnActive : ""
                          }`}
                        >
                          <span className={styles.answerItemLeft}>
                            <span className={styles.answerItemIndex}>
                              {idx + 1}
                            </span>
                            <span className={styles.answerItemLabel}>
                              {item.label}
                            </span>
                          </span>
                          <span className={styles.answerItemRef}>
                            {item.sourceRef}
                          </span>
                        </button>

                        {/* Mobile inline source excerpt directly beneath tapped item */}
                        {isItemSelected ? (
                          <div className={styles.mobileInlineExcerpt}>
                            <span className={styles.mobileExcerptTitle}>
                              {item.mobileExcerptTitle}
                            </span>
                            <p className={styles.mobileExcerptBody}>
                              {item.mobileExcerptPrefix}
                              <mark className={styles.evidenceMark}>
                                {item.mobileExcerptHighlight}
                              </mark>
                              {item.mobileExcerptSuffix}
                            </p>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
